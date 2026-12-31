import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { apply, __testing } from '../index.js';

const { RESERVED, DEFAULT_DEFER, SETTINGS_ROUTE, buildConfigUpdate, collectRegisteredTools, buildSettingsPayload } = __testing;

function fakeTools() {
    const defs = [
        { name: 'read', description: 'Read a file' },
        { name: 'my_tool', description: 'A custom resident tool' },
        { name: 'skill_search', description: 'Search skills' },
    ];
    return {
        names: () => ({ known: new Set(defs.map((d) => d.name)) }),
        getAll: () => defs,
    };
}

function makeCtx() {
    const routes = [];
    const state = { edited: null, editor: true };
    const tools = fakeTools();
    const agent = { id: 'a', ctx: { tools } };
    const editor = {
        edit: async (_entry, fn) => {
            state.edited = fn({ defer: ['Defer(*)'], noDefer: ['read'], injectPrompt: false });
            return state.edited;
        },
    };
    const ctx = {
        effect: (fn) => fn(),
        on: () => () => {},
        logger: { info() {}, warn() {} },
        agents: { list: () => [agent] },
        tools,
        systemPrompt: { section: () => () => {} },
        fiber: { entry: { id: 'lazy-tools-lite' } },
        get: (key) => key === 'configEditor' && state.editor ? editor : undefined,
        inject: (names, cb) => {
            if (names.includes('webServer')) {
                cb({ effect: (fn) => fn(), webServer: { register(route) { routes.push(route); return () => {}; } } });
            } else if (names.includes('systemPrompt')) {
                cb(ctx);
            }
        },
    };
    return { ctx, state, routes };
}

function request(method, body) {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.method = method;
    req.url = SETTINGS_ROUTE;
    req.headers = { host: '127.0.0.1:60260', origin: 'http://127.0.0.1:60260' };
    req.socket = { remoteAddress: '127.0.0.1' };
    return req;
}

function response() {
    return { status: 0, body: '', writeHead(status) { this.status = status; }, end(payload) { this.body = payload || ''; } };
}

test('skill_search is protected from tool hiding even with explicit empty noDefer', () => {
    assert.equal(RESERVED.has('skill_search'), true);
    const config = __testing.resolveConfig({ defer: ['Defer(*)'], noDefer: [] });
    assert.equal(__testing.decideDeferred('skill_search', config), false);
    assert.equal(__testing.decideDeferred('run_code', config), false);
    assert.equal(__testing.decideDeferred('my_tool', config), true);
});

test('settings payload lists registered tools without leaking hidden ones incorrectly', () => {
    const tools = fakeTools();
    const ctx = { agents: { list: () => [{ id: 'a', ctx: { tools } }] } };
    const listed = collectRegisteredTools(ctx);
    assert.deepEqual(listed.map((t) => t.name).sort(), ['my_tool', 'read', 'skill_search']);
    const payload = buildSettingsPayload({ defer: ['Defer(*)'], noDefer: ['read'] }, ctx);
    assert.equal(payload.ok, true);
    assert.equal(payload.enabled, true);
    const byName = Object.fromEntries(payload.tools.map((t) => [t.name, t]));
    assert.equal(byName.read.resident, true);
    assert.equal(byName.my_tool.deferred, true);
    assert.equal(byName.skill_search.protected, true);
    assert.equal(byName.skill_search.resident, true);
});

test('buildConfigUpdate keeps full noDefer list, protected tools and other config fields', () => {
    const known = new Set(['read', 'my_tool']);
    const next = buildConfigUpdate({ defer: ['Defer(*)'], noDefer: ['read'], injectPrompt: false, custom: 'keep' }, ['read', 'my_tool'], known, false);
    assert.deepEqual(next.defer, ['Defer(*)']);
    assert.deepEqual(next.noDefer, ['read', 'my_tool', 'run_code', 'tool_search', 'defer_execute_tool', 'skill_search']);
    assert.equal(next.injectPrompt, false);
    assert.equal(next.custom, 'keep');
    assert.throws(() => buildConfigUpdate({}, ['unknown'], known, false), (e) => e.status === 400);
    assert.throws(() => buildConfigUpdate({}, 'read', known, false), (e) => e.status === 400);
});

test('disabled lazy loading requires explicit enable before saving residents', () => {
    assert.throws(() => buildConfigUpdate({ defer: [] }, ['read'], new Set(['read']), false), (e) => e.status === 409);
    const enabled = buildConfigUpdate({ defer: [] }, ['read'], new Set(['read']), true);
    assert.deepEqual(enabled.defer, DEFAULT_DEFER);
    assert.ok(enabled.noDefer.includes('read'));
});

test('settings route GET and POST use configEditor and return errors without pretending success', async () => {
    const { ctx, routes, state } = makeCtx();
    apply(ctx, { defer: ['Defer(*)'], noDefer: ['read'], injectPrompt: false });
    assert.equal(routes.length, 1);
    assert.equal(routes[0].path, SETTINGS_ROUTE);
    const handler = routes[0].handler;
    let res = response();
    await handler(request('GET'), res);
    assert.equal(res.status, 200);
    const got = JSON.parse(res.body);
    assert.equal(got.ok, true);
    assert.ok(got.tools.some((t) => t.name === 'my_tool' && t.deferred === true));

    res = response();
    await handler(request('POST', { residentTools: ['read', 'my_tool'] }), res);
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).ok, true);
    assert.deepEqual(state.edited.defer, ['Defer(*)']);
    assert.ok(state.edited.noDefer.includes('my_tool'));
    assert.ok(state.edited.noDefer.includes('skill_search'));

    res = response();
    await handler(request('POST', { residentTools: ['does_not_exist'] }), res);
    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.body).ok, false);
});
