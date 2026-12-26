#!/usr/bin/env node
// Offline tool-usage audit for dsh-lazy-tools-lite.
// Reads DSH session logs (.jsonl / .jsonl.zstd), counts step/start and tool/call
// events in a recent window, and produces an auditable draft of low-frequency
// resident candidates. It never edits profile/plugin config or tools.
// Inspired by dsh-capability-control's log scan and lowFreqRatio rule.
// Usage: node scripts/usage-audit.mjs [--days 7] [--threshold 100] [--sid SID] [--sessions-root DIR] [--json] [--draft FILE]
// No runtime dependencies. .zstd logs need a Node.js with zlib zstd support (Node.js >= 22.15).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

export const DEFAULT_DAYS = 7;
export const DEFAULT_THRESHOLD = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
const LOG_RE = /^session.*\.jsonl(?:\.zstd)?$/;
// Reserved by the host / plugin; never suggest deferring these.
export const PROTECTED_TOOLS = new Set(['run_code', 'tool_search', 'defer_execute_tool']);

export function defaultSessionsRoot() {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    return path.join(home, 'sessions');
}

export function normalizeSid(value) {
    return String(value === undefined || value === null ? '' : value).trim().replace(/^session-/, '').toLowerCase();
}

export function listSessionLogs(sessionsRoot, sid = '') {
    const root = path.resolve(sessionsRoot);
    const wanted = normalizeSid(sid);
    const logs = [];
    function walk(dir) {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) { walk(full); continue; }
            if (!entry.isFile() || !LOG_RE.test(entry.name)) continue;
            const parent = path.basename(dir).toLowerCase();
            if (wanted !== '' && parent !== 'session-' + wanted && !parent.includes(wanted)) continue;
            logs.push({ path: full, sid: path.basename(dir) });
        }
    }
    walk(root);
    logs.sort(function (a, b) { return a.path.localeCompare(b.path); });
    return logs;
}

export function readSessionEvents(logPath) {
    const raw = fs.readFileSync(logPath);
    let text;
    if (logPath.toLowerCase().endsWith('.zstd')) {
        if (typeof zlib.zstdDecompressSync !== 'function') {
            throw new Error('Cannot read .zstd logs: this Node.js lacks zlib zstd support; use Node.js >= 22.15');
        }
        text = zlib.zstdDecompressSync(raw).toString('utf8');
    } else {
        text = raw.toString('utf8');
    }
    const events = [];
    for (const line of text.split(/\r?\n/)) {
        if (line.trim() === '') continue;
        try {
            const event = JSON.parse(line);
            if (event !== null && typeof event === 'object' && !Array.isArray(event)) events.push(event);
        } catch { /* skip malformed line */ }
    }
    return events;
}

function calledToolName(event) {
    const data = event && event.data;
    if (!data || typeof data !== 'object') return '';
    let callName = '';
    if (data.call && typeof data.call === 'object') callName = data.call.name;
    else if (typeof data.call === 'string') callName = data.call;
    const candidates = [data.name, data.toolName, data.tool, callName];
    for (const value of candidates) {
        if (typeof value === 'string' && value !== '') return value;
    }
    return '';
}

function headerToolNames(event) {
    const data = event && event.data;
    if (!data || typeof data !== 'object') return [];
    const lists = [data.header && data.header.tools, data.tools, data.request && data.request.tools];
    for (const list of lists) {
        if (!Array.isArray(list)) continue;
        const names = [];
        for (const item of list) {
            const name = typeof item === 'string' ? item : (item && typeof item === 'object' ? (item.name || item.toolName || item.tool) : '');
            if (typeof name === 'string' && name !== '') names.push(name);
        }
        if (names.length > 0) return names;
    }
    return [];
}

export function auditUsage(options = {}) {
    const sessionsRoot = path.resolve(options.sessionsRoot || defaultSessionsRoot());
    const days = options.days === undefined ? DEFAULT_DAYS : Number(options.days);
    const threshold = options.threshold === undefined ? DEFAULT_THRESHOLD : Number(options.threshold);
    const sid = options.sid === undefined ? '' : String(options.sid);
    const now = options.now === undefined ? Date.now() : Number(options.now);
    if (!Number.isFinite(days) || days < 0) throw new Error('days must be a non-negative number');
    if (!Number.isFinite(threshold) || threshold <= 0) throw new Error('threshold must be a positive number');
    if (!Number.isFinite(now)) throw new Error('now must be a finite timestamp');
    if (!fs.existsSync(sessionsRoot)) throw new Error('sessions root not found: ' + sessionsRoot);
    const logs = listSessionLogs(sessionsRoot, sid);
    const sinceMs = days > 0 ? now - days * DAY_MS : null;
    const tools = new Map();
    function entryFor(name) {
        let entry = tools.get(name);
        if (entry === undefined) {
            entry = { name: name, calls: 0, initialVisibleSessions: new Set(), headerSessions: new Set(), calledSessions: new Set() };
            tools.set(name, entry);
        }
        return entry;
    }
    let sessionsScanned = 0;
    let sessionsWithEvents = 0;
    let steps = 0;
    let toolCalls = 0;
    const bySession = [];
    for (const log of logs) {
        sessionsScanned += 1;
        let stat;
        try { stat = fs.statSync(log.path); } catch { continue; }
        if (sinceMs !== null && stat.mtimeMs < sinceMs) {
            bySession.push({ sid: log.sid, skipped: 'older than window', mtime: stat.mtime.toISOString() });
            continue;
        }
        let events;
        try { events = readSessionEvents(log.path); } catch (error) {
            bySession.push({ sid: log.sid, error: String(error && error.message ? error.message : error) });
            continue;
        }
        let localEvents = 0;
        let localSteps = 0;
        let localCalls = 0;
        let firstHeader = null;
        for (const event of events) {
            if (sinceMs !== null) {
                const time = Number(event.time);
                if (Number.isFinite(time) && time < sinceMs) continue;
            }
            localEvents += 1;
            if (event.type === 'step/start') {
                localSteps += 1;
            } else if (event.type === 'tool/call') {
                const name = calledToolName(event);
                if (name !== '') {
                    localCalls += 1;
                    const entry = entryFor(name);
                    entry.calls += 1;
                    entry.calledSessions.add(log.sid);
                }
            } else if (event.type === 'request/header') {
                const names = headerToolNames(event);
                if (names.length > 0) {
                    for (const name of names) entryFor(name).headerSessions.add(log.sid);
                    if (firstHeader === null) firstHeader = names.slice();
                }
            }
        }
        if (localEvents > 0) sessionsWithEvents += 1;
        steps += localSteps;
        toolCalls += localCalls;
        if (firstHeader !== null) {
            for (const name of firstHeader) entryFor(name).initialVisibleSessions.add(log.sid);
        }
        bySession.push({ sid: log.sid, events: localEvents, steps: localSteps, calls: localCalls });
    }
    const toolRows = Array.from(tools.values()).map(function (entry) {
        const calls = entry.calls;
        const stepsPerCall = calls > 0 ? Math.round((steps / calls) * 10) / 10 : null;
        const lowFrequency = calls === 0 || steps / calls > threshold;
        return {
            name: entry.name,
            calls: calls,
            sessionsCalled: entry.calledSessions.size,
            initialVisibleSessions: entry.initialVisibleSessions.size,
            seenInHeaderSessions: entry.headerSessions.size,
            steps: steps,
            stepsPerCall: stepsPerCall,
            lowFrequency: lowFrequency,
        };
    });
    toolRows.sort(function (a, b) { return a.calls - b.calls || a.name.localeCompare(b.name); });
    const lowFrequencyResident = toolRows.filter(function (row) {
        return row.initialVisibleSessions > 0 && row.lowFrequency && !PROTECTED_TOOLS.has(row.name);
    });
    const observedNotInitial = toolRows.filter(function (row) {
        return row.initialVisibleSessions === 0 && row.calls > 0;
    }).sort(function (a, b) { return b.calls - a.calls || a.name.localeCompare(b.name); });
    return {
        generatedAt: new Date(now).toISOString(),
        sessionsRoot: sessionsRoot,
        windowDays: days,
        since: sinceMs === null ? null : new Date(sinceMs).toISOString(),
        thresholdRatio: threshold,
        sessionsScanned: sessionsScanned,
        sessionsWithEvents: sessionsWithEvents,
        steps: steps,
        toolCalls: toolCalls,
        tools: toolRows,
        lowFrequencyResident: lowFrequencyResident,
        observedNotInitial: observedNotInitial,
        bySession: bySession,
        notes: [
            'Low-frequency rule (inspired by dsh-capability-control): calls = 0 or steps / calls > thresholdRatio.',
            'initialVisibleSessions counts sessions whose first request/header listed the tool; observedNotInitial tools were only seen after activation or in sessions without an initial list.',
            'Low frequency is a hint, not a verdict: newly installed tools and tools that are rarely needed also look cold; hidden does not mean disabled.',
            'This is an audit draft only. It never edits cordis.patch.yml or plugin config. Changing the resident set changes the tools schema and causes one prefix-cache rebuild.',
        ],
    };
}

export function formatReport(report) {
    const lines = [];
    const windowLabel = report.windowDays === 0 ? 'all history' : 'last ' + String(report.windowDays) + ' day(s)';
    lines.push('DSH tool usage audit — ' + windowLabel);
    lines.push('sessions scanned: ' + String(report.sessionsScanned) + ', with events in window: ' + String(report.sessionsWithEvents) + '; steps: ' + String(report.steps) + '; tool calls: ' + String(report.toolCalls));
    if (report.since !== null) lines.push('since: ' + report.since);
    lines.push('low-frequency rule: calls = 0 or steps / calls > ' + String(report.thresholdRatio));
    lines.push('');
    lines.push('Low-frequency resident candidates (' + String(report.lowFrequencyResident.length) + '):');
    if (report.lowFrequencyResident.length === 0) lines.push('  (none)');
    for (const row of report.lowFrequencyResident) {
        lines.push('  - ' + row.name + ': calls=' + String(row.calls) + ', steps/call=' + (row.stepsPerCall === null ? 'n/a' : String(row.stepsPerCall)) + ', initially visible in ' + String(row.initialVisibleSessions) + ' session(s)');
    }
    lines.push('');
    lines.push('Tools not initially visible but called (' + String(report.observedNotInitial.length) + '):');
    if (report.observedNotInitial.length === 0) lines.push('  (none)');
    for (const row of report.observedNotInitial) {
        lines.push('  - ' + row.name + ': calls=' + String(row.calls) + ', steps/call=' + (row.stepsPerCall === null ? 'n/a' : String(row.stepsPerCall)) + ', sessions called=' + String(row.sessionsCalled));
    }
    lines.push('');
    lines.push('Notes:');
    for (const note of report.notes || []) lines.push('  - ' + note);
    return lines.join('\n');
}

export function parseArgs(argv = process.argv.slice(2)) {
    const options = {
        days: DEFAULT_DAYS,
        threshold: DEFAULT_THRESHOLD,
        sessionsRoot: defaultSessionsRoot(),
        sid: '',
        json: false,
        draft: '',
        help: false,
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--json') { options.json = true; continue; }
        if (arg === '--help' || arg === '-h') { options.help = true; continue; }
        let key = arg;
        let inlineValue = null;
        if (arg.startsWith('--') && arg.indexOf('=') > 2) {
            const at = arg.indexOf('=');
            key = arg.slice(0, at);
            inlineValue = arg.slice(at + 1);
        }
        const takeValue = function () {
            if (inlineValue !== null) return inlineValue;
            if (i + 1 >= argv.length) throw new Error('missing value for ' + key);
            i += 1;
            return argv[i];
        };
        if (key === '--days') options.days = Number(takeValue());
        else if (key === '--threshold') options.threshold = Number(takeValue());
        else if (key === '--sessions-root') options.sessionsRoot = takeValue();
        else if (key === '--sid') options.sid = takeValue();
        else if (key === '--draft') options.draft = takeValue();
        else throw new Error('unknown option: ' + arg);
    }
    return options;
}

export function usage() {
    return 'Usage: node scripts/usage-audit.mjs [--days 7] [--threshold 100] [--sid SID] [--sessions-root DIR] [--json] [--draft FILE]';
}

async function main() {
    try {
        const options = parseArgs();
        if (options.help) { console.log(usage()); return; }
        const report = auditUsage(options);
        if (options.draft !== '') {
            const target = path.resolve(options.draft);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, JSON.stringify(report, null, 2) + '\n', 'utf8');
            console.error('Draft written: ' + target);
        }
        if (options.json) console.log(JSON.stringify(report, null, 2));
        else console.log(formatReport(report));
    } catch (error) {
        console.error('usage-audit: ' + String(error && error.message ? error.message : error));
        console.error(usage());
        process.exitCode = 1;
    }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
    await main();
}
