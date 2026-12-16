#!/usr/bin/env node
// Measure DSH tool schema sizes from a session log or a JSON tools snapshot.
// Usage:
//   node scripts/measure-schema.mjs <session.jsonl|session.jsonl.zstd|tools.json> [--hidden-count N] [--header first|last] [--json]
// No runtime dependencies. .zstd support requires Node.js >= 22.15 (zlib.zstdDecompressSync).
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';

const argv = process.argv.slice(2);
const opts = { input: null, hiddenCount: null, header: 'first', json: false };
for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--hidden-count') opts.hiddenCount = Number.parseInt(argv[++i], 10);
    else if (arg === '--header') opts.header = argv[++i] === 'last' ? 'last' : 'first';
    else if (arg === '--help' || arg === '-h') {
        console.log('Usage: node scripts/measure-schema.mjs <session.jsonl[.zstd]|tools.json> [--hidden-count N] [--header first|last] [--json]');
        process.exit(0);
    } else if (opts.input === null) opts.input = arg;
    else { console.error('Unexpected argument: ' + arg); process.exit(2); }
}
if (!opts.input) { console.error('Missing input path. Try --help.'); process.exit(2); }
if (opts.hiddenCount !== null && (!Number.isFinite(opts.hiddenCount) || opts.hiddenCount < 0)) {
    console.error('--hidden-count must be a non-negative integer'); process.exit(2);
}
function readInput(file) {
    const buf = fs.readFileSync(file);
    if (/\.zstd?$/i.test(file)) {
        if (typeof zlib.zstdDecompressSync !== 'function') {
            throw new Error('This Node.js lacks zlib.zstdDecompressSync; use Node >= 22.15 or decompress the session to .jsonl first.');
        }
        return zlib.zstdDecompressSync(buf).toString('utf8');
    }
    return buf.toString('utf8');
}
function extract(file, text) {
    // Try a plain JSON snapshot first.
    try {
        const parsed = JSON.parse(text);
        let tools = null;
        if (Array.isArray(parsed)) tools = parsed;
        else if (parsed && Array.isArray(parsed.tools)) tools = parsed.tools;
        if (tools) return { tools, headerLabel: 'json snapshot', hiddenFromLog: null };
    } catch { /* not a single JSON document; treat as JSONL session log */ }
    const headerSets = [];
    for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event && event.type === 'request/header' && event.data && event.data.header && Array.isArray(event.data.header.tools)) {
            headerSets.push(event.data.header.tools);
        }
    }
    if (headerSets.length === 0) throw new Error('No tools snapshot found (expected request/header.header.tools in a DSH session log, or a JSON tools array).');
    const tools = opts.header === 'last' ? headerSets[headerSets.length - 1] : headerSets[0];
    // A verification session records "Still hidden: X of TOTAL." in tool output text.
    const matches = [...text.matchAll(/Still hidden:\s*(\d+)\s+of\s+(\d+)\./g)];
    const hiddenFromLog = matches.length > 0 ? { remaining: Number(matches[0][1]), total: Number(matches[0][2]) } : null;
    return { tools, headerLabel: opts.header + ' request/header (' + headerSets.length + ' header(s) in log)', hiddenFromLog };
}
const text = readInput(opts.input);
const { tools, headerLabel, hiddenFromLog } = extract(opts.input, text);
const rows = tools.map((tool) => {
    const chars = JSON.stringify(tool).length;
    return {
        name: tool.name || (tool.function && tool.function.name) || '(unnamed)',
        jsonChars: chars,
        tokensChars4: Math.round(chars / 4),
        tokensChars35: Math.round(chars / 3.5)
    };
});
const totalChars = rows.reduce((sum, row) => sum + row.jsonChars, 0);
const visibleCount = rows.length;
const avgChars = totalChars / visibleCount;
const hiddenCount = opts.hiddenCount !== null ? opts.hiddenCount : hiddenFromLog ? hiddenFromLog.total : null;
const hiddenChars = hiddenCount === null ? null : Math.round(avgChars * hiddenCount);
const report = {
    source: path.resolve(opts.input),
    header: headerLabel,
    visibleTools: visibleCount,
    visibleJsonChars: totalChars,
    averageJsonChars: Math.round(avgChars),
    visibleTokenEstimate: { charsPerToken4: Math.round(totalChars / 4), charsPerToken35: Math.round(totalChars / 3.5) },
    hiddenToolsReported: hiddenCount,
    hiddenEstimate: hiddenChars === null ? null : {
        jsonChars: hiddenChars,
        tokensCharsPerToken4: Math.round(hiddenChars / 4),
        tokensCharsPerToken35: Math.round(hiddenChars / 3.5)
    },
    totalTools: hiddenCount === null ? null : visibleCount + hiddenCount,
    hiddenShare: hiddenChars === null ? null : Number((hiddenChars / (totalChars + hiddenChars)).toFixed(3)),
    note: 'Hidden tool schemas are omitted from masked session logs. When the hidden count comes from session output, hidden schema chars/tokens are estimated from the average visible tool schema in this snapshot; use --hidden-count to override.',
    tools: rows.sort((a, b) => b.jsonChars - a.jsonChars)
};
if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
} else {
    const n = (v) => v === null ? 'n/a' : v.toLocaleString('en-US');
    console.log('DSH tool schema measurement');
    console.log('source: ' + report.source);
    console.log('snapshot: ' + report.header);
    console.log('visible tools: ' + n(visibleCount) + ' | schema chars: ' + n(totalChars) + ' (avg ' + n(report.averageJsonChars) + '/tool)');
    console.log('visible token estimate: ~' + n(report.visibleTokenEstimate.charsPerToken4) + ' - ~' + n(report.visibleTokenEstimate.charsPerToken35) + ' (chars/4 - chars/3.5)');
    if (hiddenCount !== null) {
        console.log('hidden tools reported: ' + n(hiddenCount));
        console.log('hidden schema chars (estimated): ' + n(report.hiddenEstimate.jsonChars));
        console.log('hidden token estimate: ~' + n(report.hiddenEstimate.tokensCharsPerToken4) + ' - ~' + n(report.hiddenEstimate.tokensCharsPerToken35));
        console.log('total tools: ' + n(report.totalTools) + ' | hidden share of schema chars: ~' + (report.hiddenShare * 100).toFixed(1) + '%');
    } else {
        console.log('hidden tools reported: n/a (pass --hidden-count N to estimate hidden schema size)');
    }
    console.log('note: ' + report.note);
    console.log('visible tools by schema size:');
    for (const row of report.tools) {
        console.log('  ' + row.name.padEnd(28) + ' ' + n(row.jsonChars).padStart(7) + ' chars  (~' + n(row.tokensChars4) + '-' + n(row.tokensChars35) + ' tokens)');
    }
}
