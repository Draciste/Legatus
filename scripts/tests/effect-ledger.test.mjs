import { integrationSkip, requireProcess, requireJobPage } from '../test-qualification.mjs';
// An independent recipient ledger. Only the SDK test transport has write
// access. Simulated failures have to fire at the selected boundary.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { buildClient, runInvocation } from '../openai-agents.mjs';

const script = name => fileURLToPath(new URL('../' + name, import.meta.url));
const input = 'Část 1\r\n' + 'μ'.repeat(4095) + ' • 防 🫛 ' + 'end-419';
const request = { input, model: 'fixture', background: true, store: true, reasoning: { effort: 'high' } };
const create = { action: 'responses.create', request };
const retrieve = id => ({ action: 'responses.retrieve', id });
const cancel = id => ({ action: 'responses.cancel', id });
const message = { type: 'message', id: 'msg_1', status: 'completed', role: 'assistant',
    content: [{ type: 'output_text', text: 'result-419' }] };
async function temp(t) {
    const dir = await mkdtemp(join(tmpdir(), 'Legatus účinky '));
    t.after(() => rm(dir, { recursive: true, force: true }));
    return dir;
}

async function recipient() {
    const calls = [], jobs = new Map(), faults = [];
    let mode = '';
    const sdk = await buildClient('fixture', script('agents-sdk/'), async (url, options) => {
        const path = new URL(url).pathname;
        const body = options.body ? JSON.parse(options.body) : undefined;
        calls.push({ method: options.method, path, body });
        let job;
        if (path === '/v1/responses' && options.method === 'POST') {
            const id = 'resp_' + (jobs.size + 1);
            job = { object: 'response', id, status: 'queued', model: body.model,
                store: true, reasoning: body.reasoning, output: [] };
            jobs.set(id, job);
            if (mode === 'lose-ack') {
                faults.push(mode);
                throw Error('Acknowledgement lost');
            }
            if (mode === 'missing-effort') delete job.reasoning;
            if (mode === 'missing-model') delete job.model;
            if (mode === 'changed-effort') job.reasoning = { effort: 'low' };
            if (mode === 'changed-model') job.model = 'fixture-other';
            if (mode === 'failed') job.status = 'failed';
            if (mode === 'immediate' || body.stream) {
                job.status = 'completed';
                job.output = [message];
            }
            if (body.stream) {
                if (['cut','whole'].includes(mode)) {
                    job.output = [structuredClone(message)];
                    job.output[0].content[0].text = 'Ž🪶東京';
                }
                const frames = [{ type: 'response.created', sequence_number: 0,
                    response: { ...job, output: [], status: 'in_progress' } },
                    { type: 'response.completed', sequence_number: 1, response: job }];
                const data = Buffer.from(frames.map(x => 'data: ' + JSON.stringify(x) + '\n\n').join(''));
                return new Response(new ReadableStream({ start(c) {
                    const end = mode === 'cut' ? data.indexOf(Buffer.from('🪶')) + 2 : data.length;
                    for (const byte of data.subarray(0, end)) c.enqueue(Uint8Array.of(byte));
                    c.close();
                } }), { headers: { 'content-type': 'text/event-stream' } });
            }
        } else {
            const [, , , id, route] = path.split('/');
            job = jobs.get(id);
            if (route === 'cancel' && options.method === 'POST' && job.status !== 'completed') job.status = 'cancelled';
        }
        return Response.json(job);
    });
    async function call(invocation, fault = '') {
        mode = fault;
        const old = process.exitCode, lines = [];
        try {
            process.exitCode = 0;
            await runInvocation(sdk, { timeoutSeconds: 10, ...invocation }, data => lines.push(structuredClone(data)));
            return { code: process.exitCode, end: lines.at(-1), lines };
        } finally { process.exitCode = old; }
    }
    return { jobs, calls, faults, call };
}

test('ledger separates preflight, lost acknowledgement, recovery and independent background jobs', async t => {
    const dir = await temp(t), service = await recipient();
    const checkpointPath = join(dir, 'first.jsonl');
    const bad = await service.call({ ...create, request: { ...request, prompt: { id: 'unknown' } } });
    assert.equal(bad.end.dispatch, 'not-attempted');
    assert.equal(service.calls.length, 0);
    const lost = await service.call({ ...create, checkpointPath }, 'lose-ack');
    assert.deepEqual(service.faults, ['lose-ack']);
    assert.equal(lost.end.dispatch, 'attempted');
    assert.equal(lost.end.outcomeUnconfirmed, true);
    assert.deepEqual(service.calls.map(c => c.body), [request]);
    const journal = await readFile(checkpointPath, 'utf8');
    assert.ok(!journal.includes('end-419'));
    assert.equal(JSON.parse(journal.trimEnd().split('\n').at(-1)).outcomeUnconfirmed, true);
    const replay = await service.call({ ...create, checkpointPath });
    assert.equal(replay.code, 1);
    assert.equal(service.jobs.size, 1);
    assert.equal(await readFile(checkpointPath, 'utf8'), journal);
    // An operator recovered the ID independently. No second create to fetch it.
    const [id] = service.jobs.keys();
    for (const status of ['queued', 'in_progress', 'completed']) {
        Object.assign(service.jobs.get(id), { status, output: status === 'completed' ? [message] : [] });
        const read = await service.call(retrieve(id));
        assert.equal(read.end.receipt.resourceStatus, status);
        assert.equal(read.end.receipt.nextStep, status === 'completed' ? 'inspect-output' : 'monitor');
        assert.equal(read.end.receipt.resourceId, id);
    }
    assert.deepEqual(service.calls.map(c => c.method), ['POST', 'GET', 'GET', 'GET']);
    const second = await service.call(create, 'immediate');
    assert.equal(second.end.receipt.nextStep, 'inspect-output');
    assert.notEqual(second.end.receipt.resourceId, id);
    assert.equal(service.jobs.size, 2);
});

test('server effect wins over a cancellation race and a late read never issues another cancellation', async () => {
    const service = await recipient();
    const first = (await service.call(create)).end.receipt.resourceId;
    const second = (await service.call(create, 'immediate')).end.receipt.resourceId;
    const raced = await service.call(cancel(second));
    assert.equal(raced.end.receipt.actionEffect.state, 'ended-without-confirmed-effect');
    assert.equal(raced.end.receipt.nextStep, 'review');
    assert.equal(raced.code, 1);
    assert.equal(service.jobs.get(first).status, 'queued');
    assert.equal((await service.call(cancel(first))).end.receipt.actionEffect.state, 'confirmed');
    for (const id of [second, first]) await service.call(retrieve(id));
    assert.deepEqual([...service.jobs.values()].map(j => j.status), ['cancelled', 'completed']);
    assert.deepEqual(service.calls.slice(2).map(c => [c.method, c.path]), [
        ['POST', '/v1/responses/' + second + '/cancel'], ['POST', '/v1/responses/' + first + '/cancel'],
        ['GET', '/v1/responses/' + second], ['GET', '/v1/responses/' + first]]);
});

test('S04a S17a a truncated final event cannot prove delivery and recovery does not repeat the write', async t => {
    const dir = await temp(t), service = await recipient();
    for (const mode of ['cut', 'whole']) {
        const checkpointPath = join(dir, mode);
        const first = await service.call({ ...create, request: { ...request, stream: true }, checkpointPath }, mode);
        const job = [...service.jobs.values()].at(-1);
        assert.equal(first.end.receipt.resourceId, job.id);
        const events = (await readFile(checkpointPath, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
        assert.equal(events.some(e => e.phase === 'terminal_event'), mode === 'whole');
        if (mode === 'cut') {
            assert.notEqual(first.end.receipt.nextStep, 'inspect-output');
            assert.equal(first.code, 1);
        } else {
            assert.equal(first.code, 0);
            assert.equal(first.end.receipt.nextStep, 'inspect-output');
            assert.ok(JSON.stringify(first.lines).includes('Ž🪶東京'));
        }
        const read = await service.call(retrieve(job.id));
        assert.equal(read.code, 0);
        assert.equal(read.end.receipt.nextStep, 'inspect-output');
        assert.equal(read.end.data.output[0].content[0].text, 'Ž🪶東京');
    }
    assert.deepEqual(service.calls.map(c=>c.method), ['POST','GET','POST','GET']);
    assert.equal(service.jobs.size, 2);
});

test('terminal streaming checkpoint alone retains the actual model and effort even before stream cleanup', async t => {
    const dir = await temp(t);
    const service = await recipient();
    for (const mode of ['same', 'changed-effort', 'missing-effort', 'changed-model']) {
        const checkpointPath = join(dir, mode);
        const result = await service.call({ ...create, request: { ...request, stream: true }, checkpointPath }, mode);
        const events = (await readFile(checkpointPath, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
        const terminal = events.find(x => x.phase === 'terminal_event');
        const job = [...service.jobs.values()].at(-1);
        assert.ok(terminal);
        assert.equal(terminal.resourceId, job.id);
        assert.equal(terminal.reportedModel, job.model);
        assert.equal(terminal.reportedEffort, job.reasoning?.effort);
        assert.equal(result.end.receipt.nextStep, mode === 'same' ? 'inspect-output' : 'review');
        assert.equal(result.end.receipt.resourceId, job.id);
    }
});


test('fresh job reader and MCP preserve execution mismatches and never replay a request', {
    skip: integrationSkip()
}, async t => {
    const service = await recipient(), dir = await temp(t);
    const variants = ['same', 'changed-effort', 'changed-model', 'missing-effort', 'missing-model', 'failed'];
    for (const mode of variants) {
        const receipt = (await service.call({ ...create, checkpointPath: join(dir, mode + '.jsonl') }, mode)).end.receipt;
        assert.equal(receipt.nextStep, mode === 'same' ? 'monitor' : mode === 'failed' ? 'blocked' : 'review');
    }
    const cli = spawnSync('pwsh', ['-NoProfile', '-File', script('openai-jobs.ps1'), dir, '-WithNext'],
        { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    requireProcess(cli, 'PowerShell mismatch inventory');
    const input = [['initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } }],
        ['tools/call', { name: 'list_jobs', arguments: {} }],
        ['tools/call', { name: 'find_action', arguments: { query: 'batch.check', readOnly: true } }]]
        .map(([method, params], id) => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n').join('');
    const server = spawnSync(process.execPath, [script('openai-workbench-mcp.mjs'), dir, dir],
        { input, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    requireProcess(server, 'MCP mismatch inventory');
    const replies = server.stdout.trimEnd().split('\n').map(x => JSON.parse(x));
    const tool = id => {
        const row = replies.find(x => x.id === id);
        assert.ok(row?.result && !row.result.isError, JSON.stringify(row?.result?.structuredContent ?? row?.error));
        return JSON.parse(row.result.content[0].text);
    };
    assert.equal(tool(2).matches[0].action, 'batch.check');
    const summarize = rows => rows.map(x => [basename(x.checkpoint, '.jsonl'), x.next.category,
        x.next.action, x.next.id, x.reportedEffort, x.serverStateVerified]).sort();
    const jobs = summarize(JSON.parse(cli.stdout));
    const first = replies.find(row => row.id === 1);
    assert.ok(first?.result && !first.error, JSON.stringify(first?.error));
    const page = requireJobPage(first.result);
    assert.equal(page.hasMore, false, 'Small execution inventory should fit on a single page');
    assert.deepEqual(summarize(page.jobs), jobs);
    assert.equal(jobs.length, variants.length);
    for (const [mode, category, action, id, effort, verified] of jobs) {
        assert.equal(category, mode === 'same' || mode === 'failed' ? 'verify_remote' : 'review_execution', mode);
        assert.equal(action, 'responses.retrieve');
        assert.equal(id, 'resp_' + (variants.indexOf(mode) + 1));
        assert.equal(verified, false);
        assert.equal(effort, service.jobs.get(id).reasoning?.effort);
    }
    assert.equal(service.calls.length, variants.length);
});
