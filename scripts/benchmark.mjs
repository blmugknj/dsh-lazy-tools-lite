#!/usr/bin/env node
// Zero-dependency benchmark for dsh-lazy-tools-lite state logic.
// Run: node scripts/benchmark.mjs
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { __testing } from '../index.js';

const { createState, resolveConfig, DEFAULT_RESIDENT } = __testing;
const logger = { warn: () => {}, info: () => {} };
const flush = () => Promise.resolve();

function fakeTools(names) {
    const all = new Map();
    for (const name of names) all.set(name, { name, description: name + ' does something' });
    const denied = new Set();
    const registered = new Map();
    let restrictCalls = 0;
    return {
        getAll() { return Array.from(all.values()).filter((d) => !denied.has(d.name)); },
        names() { const s = new Set(all.keys()); return { restrictable: new Set(s), known: s }; },
        register(definition) {
            registered.set(definition.name, definition);
            all.set(definition.name, definition);
            return () => { registered.delete(definition.name); all.delete(definition.name); };
        },
        restrict(filter) {
            restrictCalls += 1;
            const deny = filter && Array.isArray(filter.deny) ? filter.deny : [];
            for (const name of deny) denied.add(name);
            return () => { for (const name of deny) denied.delete(name); };
        },
        _add(name, description) { all.set(name, { name, description: typeof description === 'string' ? description : name + ' does something' }); },
        _remove(name) { all.delete(name); },
        _denied: denied,
        _registered: registered,
        get _restrictCalls() { return restrictCalls; },
        _resetRestrictCalls() { restrictCalls = 0; }
    };
}

const result = {};

// 1) Search hot path: 243 visible+deferred tools, 5 queries per call.
{
    const names = [...DEFAULT_RESIDENT, ...Array.from({ length: 230 }, (_, i) => 'bench_tool_' + String(i).padStart(3, '0'))];
    const tools = fakeTools(names);
    const state = createState(tools, resolveConfig(undefined), logger, undefined);
    state.start();
    for (let i = 0; i < 10; i++) state.search({ queries: ['pdf', 'video', 'audio', 'tool', 'image'], limit: 5 });
    const rounds = 200;
    const t0 = performance.now();
    for (let i = 0; i < rounds; i++) state.search({ queries: ['pdf', 'video', 'audio', 'tool', 'image'], limit: 5 });
    const elapsed = performance.now() - t0;
    result.searchMsPerCall = Number((elapsed / rounds).toFixed(3));
    result.searchTools = names.length;
    result.searchRounds = rounds;
    state.dispose();
}

// 2) Batch N deferred tool registrations in one tick -> one restrict.
{
    const tools = fakeTools(['read', 'ffmpeg_probe']);
    const state = createState(tools, resolveConfig({ defer: ['ffmpeg_*'] }), logger, undefined);
    state.start();
    tools._resetRestrictCalls();
    for (let i = 0; i < 10; i++) {
        tools._add('ffmpeg_late_' + i, 'Late tool ' + i);
        state.toolsChanged();
    }
    const beforeFlush = tools._restrictCalls;
    await flush();
    result.batchDeferred = { count: 10, restrictCalls: tools._restrictCalls, beforeFlush };
    assert.equal(beforeFlush, 0);
    assert.equal(tools._restrictCalls, 1);
    for (let i = 0; i < 10; i++) assert.equal(tools._denied.has('ffmpeg_late_' + i), true);
    state.dispose();
}

// 3) 200 resident additions in one tick -> zero restrict.
{
    const tools = fakeTools(['read', 'ffmpeg_probe']);
    const state = createState(tools, resolveConfig({ defer: ['ffmpeg_*'] }), logger, undefined);
    state.start();
    tools._resetRestrictCalls();
    for (let i = 0; i < 200; i++) {
        tools._add('resident_extra_' + String(i).padStart(3, '0'), 'Resident tool');
        state.toolsChanged();
    }
    await flush();
    result.batchResident = { count: 200, restrictCalls: tools._restrictCalls, probeStillDenied: tools._denied.has('ffmpeg_probe') };
    assert.equal(tools._restrictCalls, 0);
    assert.equal(tools._denied.has('ffmpeg_probe'), true);
    state.dispose();
}

// 4) Explicit activation remains synchronous.
{
    const tools = fakeTools(['read', 'ffmpeg_probe', 'ffmpeg_encode']);
    const state = createState(tools, resolveConfig({ defer: ['ffmpeg_*'] }), logger, undefined);
    state.start();
    tools._resetRestrictCalls();
    const changed = state.search({ tool_names: ['ffmpeg_probe'] });
    result.explicitActivation = {
        activated: changed.activated,
        restrictCalls: tools._restrictCalls,
        immediatelyCallable: !tools._denied.has('ffmpeg_probe'),
        otherStillDenied: tools._denied.has('ffmpeg_encode')
    };
    assert.deepEqual(changed.activated, ['ffmpeg_probe']);
    assert.equal(tools._restrictCalls, 1);
    assert.equal(tools._denied.has('ffmpeg_probe'), false);
    assert.equal(tools._denied.has('ffmpeg_encode'), true);
    tools._resetRestrictCalls();
    tools._remove('ffmpeg_probe');
    state.toolsChanged();
    await flush();
    result.unchangedDenySkip = { restrictCalls: tools._restrictCalls, otherStillDenied: tools._denied.has('ffmpeg_encode') };
    assert.equal(tools._restrictCalls, 0);
    assert.equal(tools._denied.has('ffmpeg_encode'), true);
    state.dispose();
}

console.log(JSON.stringify(result, null, 2));
