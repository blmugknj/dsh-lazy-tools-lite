import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { auditUsage, DEFAULT_DAYS, DEFAULT_THRESHOLD, formatReport, parseArgs, PROTECTED_TOOLS } from '../scripts/usage-audit.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const HERE = path.dirname(fileURLToPath(import.meta.url));

function makeTempDir(prefix) {
    const candidates = [os.tmpdir(), process.env.LAZY_TOOLS_TEST_TMP, path.resolve(HERE, '../../..')]
        .filter(function (value) { return typeof value === 'string' && value !== ''; });
    for (const base of candidates) {
        try {
            return fs.mkdtempSync(path.join(base, prefix));
        } catch { /* try the next writable location */ }
    }
    throw new Error('usage-audit tests need a writable temp directory');
}

function event(type, data, time) {
    return { type: type, time: time, data: data };
}

function writeSession(root, sid, events, compressed = false) {
    const dir = path.join(root, 'session-' + sid);
    fs.mkdirSync(dir, { recursive: true });
    const text = events.map(function (item) { return JSON.stringify(item); }).join('\n') + '\n';
    if (compressed) fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(text, 'utf8')));
    else fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), text, 'utf8');
}

test('usage audit counts windowed steps/calls and finds low-frequency resident candidates', function () {
    const root = makeTempDir('.tmp-usage-');
    try {
        const now = Date.UTC(2026, 11, 26, 4, 0, 0);
        const recent = now - DAY_MS;
        const old = now - 10 * DAY_MS;
        const events = [
            event('request/header', { header: { tools: [{ name: 'read' }, { name: 'write' }, { name: 'rare_tool' }, { name: 'run_code' }] } }, recent),
        ];
        for (let i = 0; i < 100; i += 1) events.push(event('step/start', {}, recent + i));
        for (let i = 0; i < 100; i += 1) events.push(event('tool/call', { name: 'read' }, recent + i));
        for (let i = 0; i < 2; i += 1) events.push(event('tool/call', { name: 'write' }, recent + i));
        for (let i = 0; i < 5; i += 1) events.push(event('tool/call', { name: 'run_code' }, recent + i));
        for (let i = 0; i < 10; i += 1) events.push(event('tool/call', { name: 'deferred_hot' }, recent + i));
        writeSession(root, 'recent-a', events);
        writeSession(root, 'old-b', [
            event('request/header', { header: { tools: [{ name: 'old_resident' }] } }, old),
            event('step/start', {}, old),
            event('tool/call', { name: 'old_resident' }, old),
        ]);
        const report = auditUsage({ sessionsRoot: root, days: DEFAULT_DAYS, threshold: DEFAULT_THRESHOLD, now: now });
        assert.equal(report.sessionsScanned, 2);
        assert.equal(report.sessionsWithEvents, 1);
        assert.equal(report.steps, 100);
        assert.equal(report.toolCalls, 117);
        assert.deepEqual(report.lowFrequencyResident.map(function (row) { return row.name; }), ['rare_tool']);
        const rare = report.lowFrequencyResident[0];
        assert.equal(rare.calls, 0);
        assert.equal(rare.stepsPerCall, null);
        assert.equal(rare.lowFrequency, true);
        const write = report.tools.find(function (row) { return row.name === 'write'; });
        assert.equal(write.stepsPerCall, 50);
        assert.equal(write.lowFrequency, false);
        const hot = report.observedNotInitial.find(function (row) { return row.name === 'deferred_hot'; });
        assert.equal(hot.calls, 10);
        assert.equal(hot.initialVisibleSessions, 0);
        assert.ok(!report.lowFrequencyResident.some(function (row) { return PROTECTED_TOOLS.has(row.name); }));
        const stricter = auditUsage({ sessionsRoot: root, days: DEFAULT_DAYS, threshold: 20, now: now });
        assert.deepEqual(stricter.lowFrequencyResident.map(function (row) { return row.name; }).sort(), ['rare_tool', 'write']);
        const text = formatReport(report);
        assert.match(text, /rare_tool/);
        assert.match(text, /prefix-cache/);
        assert.match(text, /Low-frequency resident candidates/);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('usage audit can read zstd logs and filter by session id', { skip: typeof zlib.zstdCompressSync !== 'function' }, function () {
    const root = makeTempDir('.tmp-usage-zstd-');
    try {
        const time = Date.UTC(2026, 10, 1, 12, 0, 0);
        writeSession(root, 'zstd-a', [
            event('request/header', { header: { tools: [{ name: 'alpha' }, { name: 'beta' }] } }, time),
            event('step/start', {}, time + 1),
            event('tool/call', { name: 'alpha' }, time + 2),
        ], true);
        writeSession(root, 'plain-b', [
            event('request/header', { header: { tools: [{ name: 'gamma' }] } }, time),
            event('step/start', {}, time + 1),
        ]);
        const report = auditUsage({ sessionsRoot: root, days: 0, threshold: 100, sid: 'session-zstd-a', now: time + 1000 });
        assert.equal(report.sessionsScanned, 1);
        assert.equal(report.steps, 1);
        assert.equal(report.toolCalls, 1);
        assert.equal(report.tools.find(function (row) { return row.name === 'alpha'; }).calls, 1);
        assert.equal(report.tools.some(function (row) { return row.name === 'gamma'; }), false);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('usage audit rejects a missing sessions root', function () {
    const root = path.join(HERE, '.tmp-usage-none-' + String(process.pid));
    assert.throws(function () { auditUsage({ sessionsRoot: root }); }, /sessions root not found/);
});

test('usage audit CLI argument parser defaults and flags', function () {
    const defaults = parseArgs([]);
    assert.equal(defaults.days, DEFAULT_DAYS);
    assert.equal(defaults.threshold, DEFAULT_THRESHOLD);
    assert.equal(defaults.json, false);
    const parsed = parseArgs(['--days=3', '--threshold', '20', '--sid', 'session-abc', '--json', '--draft', 'draft.json']);
    assert.equal(parsed.days, 3);
    assert.equal(parsed.threshold, 20);
    assert.equal(parsed.sid, 'session-abc');
    assert.equal(parsed.json, true);
    assert.equal(parsed.draft, 'draft.json');
    assert.throws(function () { parseArgs(['--days']); }, /missing value/);
    assert.throws(function () { parseArgs(['--unknown']); }, /unknown option/);
});
