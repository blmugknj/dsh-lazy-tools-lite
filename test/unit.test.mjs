import assert from 'node:assert/strict';
import test from 'node:test';
import { __testing } from '../index.js';

const { decideDeferred, resolveConfig, createState, matches, scoreTool, summarizeDescription, expandQueryTerms } = __testing;

function fakeTools(names) {
    const all = new Map();
    for (const name of names) all.set(name, { name: name, description: name + ' does something' });
    const denied = new Set();
    const registered = new Map();
    let restrictCalls = 0;
    return {
        view() {
            const visible = new Map();
            for (const [name, definition] of all) {
                if (denied.has(name)) continue;
                visible.set(name, definition);
            }
            return { visible: visible };
        },
        getAll() {
            return Array.from(all.values()).filter((definition) => !denied.has(definition.name));
        },
        names() {
            const names = new Set(all.keys());
            return { restrictable: new Set(names), known: names };
        },
        register(definition) {
            registered.set(definition.name, definition);
            all.set(definition.name, definition);
            return function () {
                registered.delete(definition.name);
                all.delete(definition.name);
            };
        },
        restrict(filter) {
            restrictCalls += 1;
            const deny = filter && Array.isArray(filter.deny) ? filter.deny : [];
            if (deny.indexOf('run_code') >= 0) throw new Error('reserved transport');
            const unknown = deny.filter((name) => !all.has(name));
            if (unknown.length > 0) throw new Error('unknown global tools: ' + unknown.join(','));
            for (const name of deny) denied.add(name);
            let lifted = false;
            return function () {
                if (lifted) return;
                lifted = true;
                for (const name of deny) denied.delete(name);
            };
        },
        _add(name, description) {
            all.set(name, { name: name, description: typeof description === 'string' ? description : name + ' does something' });
        },
        _remove(name) {
            all.delete(name);
        },
        _denied: denied,
        _registered: registered,
        get _restrictCalls() { return restrictCalls; },
        _resetRestrictCalls() { restrictCalls = 0; },
        _visible: () => Array.from(all.keys()).filter((name) => !denied.has(name)).sort(),
    };
}

const logger = { warn: () => {}, info: () => {} };

test('default preset keeps the resident core and hides the long tail', () => {
    const config = resolveConfig(undefined);
    assert.equal(decideDeferred('ffmpeg_probe', config), true);
    assert.equal(decideDeferred('voice_tts', config), true);
    assert.equal(decideDeferred('read', config), false);
    assert.equal(decideDeferred('run_code', config), false);
    assert.equal(decideDeferred('tool_search', config), false);
});

test('writing defer alone replaces the whole preset', () => {
    const config = resolveConfig({ defer: ['glob'] });
    assert.equal(decideDeferred('glob', config), true);
    assert.equal(decideDeferred('read', config), false);
    assert.equal(decideDeferred('ffmpeg_probe', config), false);
});

test('noDefer beats Defer(*)', () => {
    const config = resolveConfig({ defer: ['Defer(*)'], noDefer: ['bash', 'read_image'] });
    assert.equal(decideDeferred('bash', config), false);
    assert.equal(decideDeferred('read_image', config), false);
    assert.equal(decideDeferred('write', config), true);
});

test('Envoy routing tools in noDefer stay visible while the long tail is hidden', () => {
    const config = resolveConfig({
        defer: ['Defer(*)'],
        noDefer: ['mcp__envoy__envoy_read', 'mcp__envoy__envoy_expand', 'mcp__envoy__envoy_search'],
    });
    assert.equal(decideDeferred('mcp__envoy__envoy_read', config), false);
    assert.equal(decideDeferred('mcp__envoy__envoy_expand', config), false);
    assert.equal(decideDeferred('mcp__envoy__envoy_search', config), false);
    assert.equal(decideDeferred('ffmpeg_probe', config), true);
});

test('prompt tells the model to activate tools named by injected routing hints', () => {
    const prompt = __testing.PROMPT_SECTION;
    assert.match(prompt, /\[envoy-link-routing\]/);
    assert.match(prompt, /不要直接调用/);
    assert.match(prompt, /tool_search\(\{ queries:/);
    assert.match(prompt, /tool_search\(\{ tool_names:/);
    assert.match(prompt, /defer_execute_tool/);
    assert.match(prompt, /自动注入/);
    assert.match(prompt, /deep_ptc_tools/);
    assert.match(prompt, /下一轮/);
});

test('discovery guidance and both meta definitions stay compact', () => {
    const tools = fakeTools(['read', 'ffmpeg_probe']);
    const state = createState(tools, resolveConfig(), logger);
    state.start();
    let chars = __testing.PROMPT_SECTION.length;
    for (const key of ['tool_search', 'defer_execute_tool']) {
        const { name, description, parameters } = tools._registered.get(key);
        chars += JSON.stringify({ name, description, parameters }).length;
    }
    state.dispose();
    assert.ok(chars <= 1850, `discovery text: ${chars} chars`);
});

test('search expands Chinese capability words and normalizes names/camelCase/plurals', () => {
    assert.ok(expandQueryTerms('视频').terms.includes('video'));
    assert.ok(expandQueryTerms('网页').terms.includes('browser'));
    assert.equal(expandQueryTerms('please help 视频').terms.includes('help'), false);
    assert.ok(scoreTool('video_compose', 'Compose clips into a film.', '视频') > 0);
    assert.equal(scoreTool('read', 'Read a file.', '视频'), 0);
    assert.ok(scoreTool('job_status', 'Shows job status', 'statuses') > 0);
    assert.deepEqual(expandQueryTerms('statuses').terms, ['status']);
    assert.ok(scoreTool('runCode', 'Run codes.', 'run code') > 0);
    assert.ok(scoreTool('mcp__envoy__envoy_read', 'Read a URL.', 'envoy_read') >
        scoreTool('web_fetch', 'Read a URL.', 'envoy_read'));
});

test('summaries keep the lead sentence and trim long sentences near a word boundary', () => {
    assert.equal(summarizeDescription('Read a page. It also does other things.'), 'Read a page.');
    assert.equal(summarizeDescription('第一句介绍工具。第二句补充。'), '第一句介绍工具。');
    const long = 'word '.repeat(80);
    const summary = summarizeDescription(long);
    assert.ok(summary.length <= 180);
    assert.ok(summary.endsWith('...'));
    assert.equal(summary.slice(0, -3).endsWith(' '), false);
});

test('keyword search pages with offset and next_offset without activating tools', () => {
    const tools = fakeTools(['read', 'alpha_one', 'alpha_two', 'alpha_three']);
    const state = createState(tools, resolveConfig(undefined), logger);
    state.start();
    const first = state.search({ queries: ['alpha'], limit: 1 });
    assert.equal(first.activated.length, 0);
    assert.equal(first.matches.length, 1);
    assert.equal(first.matched_total, 3);
    assert.equal(first.next_offset, 1);
    const second = state.search({ queries: ['alpha'], limit: 1, offset: 1 });
    assert.equal(second.matches.length, 1);
    assert.notEqual(second.matches[0].name, first.matches[0].name);
    assert.equal(second.next_offset, 2);
    const third = state.search({ queries: ['alpha'], limit: 1, offset: 2 });
    assert.equal(third.matches.length, 1);
    assert.equal(third.next_offset, null);
    const rendered = tools._registered.get('tool_search').output.render(
        { queries: ['alpha'], limit: 1 }, first)[0].text;
    assert.match(rendered, /offset: 1/);
    state.dispose();
});

test('an empty defer list hides nothing', () => {
    const config = resolveConfig({ defer: [] });
    assert.equal(decideDeferred('ffmpeg_probe', config), false);
    assert.equal(decideDeferred('read', config), false);
});

test('a trailing star is a prefix wildcard only', () => {
    assert.equal(matches('ffmpeg_*', 'ffmpeg_probe'), true);
    assert.equal(matches('ffmpeg_*', 'ffmpegx'), false);
    assert.equal(matches('*', 'anything'), true);
    assert.equal(matches('read', 'read_image'), false);
});

test('start hides the tail, activation reveals one tool, dispose restores everything', () => {
    const tools = fakeTools(['read', 'write', 'ffmpeg_probe', 'voice_tts', 'ops_bash', 'run_code']);
    const state = createState(tools, resolveConfig(undefined), logger);
    state.start();

    assert.equal(tools._denied.has('ffmpeg_probe'), true);
    assert.equal(tools._denied.has('voice_tts'), true);
    assert.equal(tools._denied.has('read'), false);
    // ops_bash is a plugin tool, not part of the shipped resident core.
    assert.equal(tools._denied.has('ops_bash'), true);
    assert.equal(tools._denied.has('run_code'), false);
    assert.equal(tools._registered.has('tool_search'), true);
    assert.equal(tools._registered.has('defer_execute_tool'), true);

    const found = state.search({ queries: ['ffmpeg'] });
    assert.deepEqual(found.activated, []);
    assert.equal(found.matches.length, 1);
    assert.equal(found.matches[0].name, 'ffmpeg_probe');
    assert.equal(tools._denied.has('ffmpeg_probe'), true);
    const activated = state.search({ tool_names: ['ffmpeg_probe'] });
    assert.deepEqual(activated.activated, ['ffmpeg_probe']);
    assert.equal(tools._denied.has('ffmpeg_probe'), false);
    assert.equal(tools._denied.has('voice_tts'), true);
    assert.equal(tools._registered.has('tool_search'), true);

    const after = state.inspect();
    assert.ok(after.activated.indexOf('ffmpeg_probe') >= 0);

    state.dispose();
    assert.equal(tools._denied.size, 0);
    assert.equal(tools._registered.size, 0);
    assert.deepEqual(tools._visible().includes('voice_tts'), true);
});

test('activating by exact name works and unknown names stay untouched', () => {
    const tools = fakeTools(['read', 'ffmpeg_probe', 'voice_tts']);
    const state = createState(tools, resolveConfig(undefined), logger);
    state.start();
    const changed = state.activate(['voice_tts', 'not_a_tool']);
    assert.deepEqual(changed, ['voice_tts']);
    assert.equal(tools._denied.has('voice_tts'), false);
    assert.equal(tools._denied.has('ffmpeg_probe'), true);
    state.dispose();
});

test('apply() wires the agent/created listener and masks a real agent', async () => {
    const { apply } = await import('../index.js');
    const listeners = {};
    const hostCtx = {
        logger: logger,
        effect(fn) {
            const disposer = fn();
            return typeof disposer === 'function' ? disposer : () => {};
        },
        on(eventName, listener) {
            listeners[eventName] = listener;
            return () => {};
        },
    };
    apply(hostCtx, undefined);
    assert.equal(typeof listeners['agent/created'], 'function');

    const tools = fakeTools(['read', 'ffmpeg_probe', 'voice_tts']);
    const agentCtx = {
        tools: tools,
        effect(fn) {
            const disposer = fn();
            return typeof disposer === 'function' ? disposer : () => {};
        },
    };
    listeners['agent/created']({ agent: { id: 'a1', ctx: agentCtx } });
    assert.equal(tools._denied.has('ffmpeg_probe'), true);
    assert.equal(tools._denied.has('read'), false);
    assert.equal(tools._registered.has('tool_search'), true);
});

test('apply() adopts agents that already exist when the plugin loads', async () => {
    const { apply } = await import('../index.js');
    const tools = fakeTools(['read', 'ffmpeg_probe', 'ui_card']);
    const agent = {
        id: 'live-1',
        ctx: {
            tools: tools,
            effect(fn) {
                const disposer = fn();
                return typeof disposer === 'function' ? disposer : () => {};
            },
        },
    };
    const hostCtx = {
        logger: logger,
        effect(fn) {
            const disposer = fn();
            return typeof disposer === 'function' ? disposer : () => {};
        },
        on() {
            return () => {};
        },
        agents: { list: () => [agent] },
    };
    apply(hostCtx, undefined);
    assert.equal(tools._denied.has('ffmpeg_probe'), true);
    assert.equal(tools._denied.has('ui_card'), false);
    assert.equal(tools._registered.has('tool_search'), true);
});

test('empty defer switches off masking, meta tools, and prompt injection', async () => {
    const { apply } = await import('../index.js');
    const sections = [];
    const hostCtx = {
        logger: logger,
        effect(fn) {
            const disposer = fn();
            return typeof disposer === 'function' ? disposer : () => {};
        },
        on() {
            return () => {};
        },
        inject(names, fn) {
            if (names.indexOf('systemPrompt') >= 0) {
                fn({ systemPrompt: { section(section) { sections.push(section); return () => {}; } } });
            }
        },
    };
    apply(hostCtx, { defer: [] });
    assert.equal(sections.length, 0);
    const tools = fakeTools(['read', 'ffmpeg_probe']);
    const state = createState(tools, resolveConfig({ defer: [] }), logger);
    state.start();
    assert.equal(tools._denied.size, 0);
    assert.equal(tools._registered.size, 0);
    apply(hostCtx, undefined);
    assert.equal(sections.length, 1);
    assert.match(sections[0].text(), /deep_ptc_tools/);
});

test('defer_execute_tool distinguishes unknown, resident, and hidden names', async () => {
    const tools = fakeTools(['read', 'ffmpeg_probe']);
    const state = createState(tools, resolveConfig(undefined), logger);
    state.start();
    const definition = tools._registered.get('defer_execute_tool');
    const unknown = await definition.execute({ name: 'not_a_tool' });
    assert.equal(unknown.reason, 'unknown');
    assert.match(definition.output.render({ name: 'not_a_tool' }, unknown)[0].text, /Unknown tool: not_a_tool/);
    const resident = await definition.execute({ name: 'read' });
    assert.equal(resident.reason, 'not-deferred');
    assert.match(definition.output.render({ name: 'read' }, resident)[0].text, /Already callable: read/);
    const activated = await definition.execute({ name: 'ffmpeg_probe' });
    assert.equal(activated.activated, true);
    assert.match(definition.output.render({ name: 'ffmpeg_probe' }, activated)[0].text, /Now callable: ffmpeg_probe/);
    state.dispose();
});

test('keyword search ranks and limits without activating; deactivate and reset hide tools again', () => {
    const tools = fakeTools(['read', 'ffmpeg_probe', 'ffmpeg_encode', 'voice_tts']);
    const state = createState(tools, resolveConfig(undefined), logger);
    state.start();
    const searchDef = tools._registered.get('tool_search');
    const found = state.search({ queries: ['ffmpeg'], limit: 1 });
    assert.deepEqual(found.activated, []);
    assert.equal(found.matches.length, 1);
    assert.equal(found.matched_total, 2);
    assert.equal(found.matches[0].name, 'ffmpeg_encode');
    assert.equal(tools._denied.has('ffmpeg_encode'), true);
    assert.match(searchDef.output.render({ queries: ['ffmpeg'] }, found)[0].text, /not callable yet/);
    const activated = state.search({ tool_names: ['ffmpeg_probe', 'ffmpeg_encode'] });
    assert.deepEqual(activated.activated.sort(), ['ffmpeg_encode', 'ffmpeg_probe']);
    assert.equal(activated.matches.length, 0);
    assert.equal(tools._denied.has('ffmpeg_probe'), false);
    assert.equal(tools._denied.has('ffmpeg_encode'), false);
    const deactivated = state.search({ deactivate: ['ffmpeg_probe'] });
    assert.deepEqual(deactivated.deactivated, ['ffmpeg_probe']);
    assert.equal(tools._denied.has('ffmpeg_probe'), true);
    assert.equal(tools._denied.has('ffmpeg_encode'), false);
    const reset = state.search({ reset: true });
    assert.deepEqual(reset.deactivated, ['ffmpeg_encode']);
    assert.equal(tools._denied.has('ffmpeg_encode'), true);
    state.dispose();
});

test('tools registered after start are adopted and masked', async () => {
    const tools = fakeTools(['read', 'ffmpeg_probe']);
    const state = createState(tools, resolveConfig({ defer: ['ffmpeg_*'] }), logger);
    state.start();
    assert.equal(tools._denied.has('ffmpeg_probe'), true);
    tools._add('pdf_read', 'Reads PDF documents');
    state.toolsChanged();
    await Promise.resolve();
    assert.equal(tools._denied.has('pdf_read'), false);
    tools._add('ffmpeg_mux', 'Muxes audio and video streams');
    state.toolsChanged();
    await Promise.resolve();
    assert.equal(tools._denied.has('ffmpeg_mux'), true);
    assert.equal(tools._denied.has('ffmpeg_probe'), true);
    state.dispose();
});

test('toolsChanged refreshes descriptions for deferred hidden tools', async () => {
    const tools = fakeTools(['read', 'render_pdf']);
    tools._add('render_pdf', 'old desc alpha');
    const state = createState(tools, resolveConfig(undefined), logger);
    state.start();
    assert.equal(tools._denied.has('render_pdf'), true);
    assert.equal(state.search({ queries: ['alpha'] }).matches[0].name, 'render_pdf');
    tools._add('render_pdf', 'new desc omega');
    state.toolsChanged();
    await Promise.resolve();
    assert.deepEqual(state.search({ queries: ['alpha'] }).matches, []);
    const found = state.search({ queries: ['omega'] });
    assert.equal(found.matches.length, 1);
    assert.equal(found.matches[0].name, 'render_pdf');
    assert.match(found.matches[0].description, /new desc omega/);
    assert.equal(tools._denied.has('render_pdf'), true);
    state.dispose();
});

test('toolsChanged purges removed tools from search, counts, and activation', async () => {
    const tools = fakeTools(['read', 'render_pdf', 'ffmpeg_probe']);
    tools._add('render_pdf', 'old desc alpha');
    const state = createState(tools, resolveConfig(undefined), logger);
    state.start();
    assert.equal(state.search({ queries: ['alpha'] }).matches.length, 1);
    state.search({ tool_names: ['render_pdf'] });
    assert.equal(tools._denied.has('render_pdf'), false);
    tools._remove('render_pdf');
    state.toolsChanged();
    await Promise.resolve();
    const after = state.search({ queries: ['alpha'] });
    assert.deepEqual(after.matches, []);
    assert.equal(after.matched_total, 0);
    assert.equal(after.hidden_total, 1);
    assert.equal(after.hidden_remaining, 1);
    assert.deepEqual(state.inspect().deferred, ['ffmpeg_probe']);
    assert.deepEqual(state.inspect().activated, []);
    const definition = tools._registered.get('defer_execute_tool');
    const result = await definition.execute({ name: 'render_pdf' });
    assert.equal(result.reason, 'unknown');
    assert.match(definition.output.render({}, result)[0].text, /Unknown tool: render_pdf/);
    assert.equal(tools._denied.has('ffmpeg_probe'), true);
    state.dispose();
});

test('apply() wires tools/change to live agents', async () => {
    const { apply } = await import('../index.js');
    const listeners = {};
    const tools = fakeTools(['read', 'ffmpeg_probe']);
    const agentCtx = {
        tools: tools,
        effect(fn) {
            const disposer = fn();
            return typeof disposer === 'function' ? disposer : () => {};
        },
    };
    const hostCtx = {
        logger: logger,
        effect(fn) {
            const disposer = fn();
            return typeof disposer === 'function' ? disposer : () => {};
        },
        on(eventName, listener) {
            listeners[eventName] = listener;
            return () => {};
        },
    };
    apply(hostCtx, undefined);
    assert.equal(typeof listeners['tools/change'], 'function');
    listeners['agent/created']({ agent: { id: 'live-2', ctx: agentCtx } });
    tools._add('pdf_read', 'Reads PDF documents');
    listeners['tools/change']();
    await Promise.resolve();
    assert.equal(tools._denied.has('pdf_read'), true);
});

test('same-tick tool changes are coalesced into one mask rebuild', async () => {
    const tools = fakeTools(['read', 'ffmpeg_probe']);
    const state = createState(tools, resolveConfig({ defer: ['ffmpeg_*'] }), logger);
    state.start();
    tools._resetRestrictCalls();
    for (let i = 0; i < 10; i++) {
        tools._add('ffmpeg_late_' + i, 'Late tool ' + i);
        state.toolsChanged();
    }
    assert.equal(tools._restrictCalls, 0);
    await Promise.resolve();
    assert.equal(tools._restrictCalls, 1);
    for (let i = 0; i < 10; i++) assert.equal(tools._denied.has('ffmpeg_late_' + i), true);
    assert.equal(tools._denied.has('ffmpeg_probe'), true);
    state.dispose();
});

test('resident additions skip rebuild while explicit activation stays synchronous', async () => {
    const tools = fakeTools(['read', 'ffmpeg_probe', 'ffmpeg_encode']);
    const state = createState(tools, resolveConfig({ defer: ['ffmpeg_*'] }), logger);
    state.start();
    tools._resetRestrictCalls();
    tools._add('notes_read', 'Resident note tool');
    state.toolsChanged();
    await Promise.resolve();
    assert.equal(tools._restrictCalls, 0);
    assert.equal(tools._denied.has('notes_read'), false);
    assert.equal(tools._denied.has('ffmpeg_probe'), true);
    assert.equal(tools._denied.has('ffmpeg_encode'), true);
    const result = state.search({ tool_names: ['ffmpeg_probe'] });
    assert.deepEqual(result.activated, ['ffmpeg_probe']);
    assert.equal(tools._denied.has('ffmpeg_probe'), false);
    assert.equal(tools._denied.has('ffmpeg_encode'), true);
    assert.equal(tools._restrictCalls, 1);
    state.dispose();
});

test('removing an activated tool with unchanged deny set skips restrict', async () => {
    const tools = fakeTools(['read', 'ffmpeg_probe', 'ffmpeg_encode']);
    const state = createState(tools, resolveConfig({ defer: ['ffmpeg_*'] }), logger);
    state.start();
    state.search({ tool_names: ['ffmpeg_encode'] });
    tools._resetRestrictCalls();
    tools._remove('ffmpeg_encode');
    state.toolsChanged();
    await Promise.resolve();
    assert.equal(tools._restrictCalls, 0);
    assert.equal(tools._denied.has('ffmpeg_probe'), true);
    assert.deepEqual(state.inspect().activated, []);
    state.dispose();
});
