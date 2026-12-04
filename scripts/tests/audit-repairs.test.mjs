import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildClient, runInvocation, runWorkspace } from '../openai-agents.mjs';
import { verifyBatchArtifacts } from '../openai-batch-recovery.mjs';
import { fundingReview } from '../openai-funding.mjs';
import { trackResponseContent } from '../openai-stream-integrity.mjs';
import { discover } from '../openai-workbench.mjs';

const sdkRoot = fileURLToPath(new URL('../agents-sdk/', import.meta.url));

async function observe(run) {
    const savedExit = process.exitCode;
    const rows = [];
    try {
        process.exitCode = 0;
        await run(row => { rows.push(structuredClone(row)); });
        return { exit: process.exitCode, rows, last: rows.at(-1) };
    } finally { process.exitCode = savedExit; }
}

test('completed SSE reconciles emitted text with the same terminal item', async () => {
    const id = 'resp_fixture';
    const base = { item_id: 'msg_1', output_index: 0, content_index: 0 };
    const output = text => [{ id: base.item_id, type: 'message', content: [{ type: 'output_text', text }] }];
    async function run(terminal, extra = {}) {
        const events = [
            { type: 'response.created', sequence_number: 0, response: { object: 'response', id, status: 'queued' } },
            { ...base, type: 'response.output_text.delta', sequence_number: 1, delta: 'Ž 日本' },
            { ...base, type: 'response.output_text.done', sequence_number: 2, text: 'Ž 日本' },
            { type: 'response.completed', sequence_number: 3, response: { object: 'response', id, status: 'completed', store: false, output: terminal } },
        ].map((event, index) => index === 1 ? { ...event, ...extra } : event);
        const sse = events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join('');
        const client = await buildClient('fixture', sdkRoot, async () => new Response(sse, {
            headers: { 'content-type': 'text/event-stream' },
        }));
        return observe(emit => runInvocation(client, { action: 'responses.create', request: {
            input: 'fixture', model: 'gpt-4o-mini', stream: true,
        } }, emit));
    }
    const matching = await run(output('Ž 日本'));
    assert.equal(matching.exit, 0);
    assert.equal(matching.last.receipt.streamContentVerification.state, 'observed-parts-match');
    for (const [result, reason] of [[await run(output('different')), 'stream-output-content-mismatch'],
        [await run([]), 'stream-output-part-missing'], [await run(output('Ž 日本'), { item_id: 'other' }), 'stream-item-identity']]) {
        assert.equal(result.exit, 1);
        assert.equal(result.last.outcome, 'response-output-unverified');
        assert.equal(result.last.receipt.streamContentVerification.reason, reason);
        assert.ok(result.rows.some(row => row.event?.type === 'response.completed'));
    }
});

test('resumed stream keeps partial prefixes distinct from contradictory final evidence', () => {
    const item = { item_id: 'fc_1', output_index: 0 };
    const terminal = { status: 'completed', output: [{ id: 'fc_1', type: 'function_call', arguments: '{"x":1}' }] };
    const resumed = trackResponseContent({ resumed: true });
    resumed.observe({ ...item, type: 'response.function_call_arguments.delta', delta: '1}' });
    assert.equal(resumed.verify(terminal).state, 'partial');
    resumed.observe({ ...item, type: 'response.function_call_arguments.done', arguments: '{"x":2}' });
    assert.equal(resumed.verify(terminal).reason, 'stream-output-content-mismatch');
    const unicode = trackResponseContent();
    const target = { output_index: 0, item_id: 'm', content_index: 0 };
    unicode.observe({ ...target, type: 'response.output_text.delta', delta: '\ud83d' });
    unicode.observe({ ...target, type: 'response.output_text.delta', delta: '\ude80' });
    assert.equal(unicode.verify({ status: 'completed', output: [{ id: 'm', type: 'message',
        content: [{ type: 'output_text', text: '🚀' }] }] }).state, 'observed-parts-match');
});

test('Workspace unsupported attachments never dispatch and inactive launcher flags still work', async () => {
    let calls = 0;
    const invocation = { action: 'workspace.trigger', id: 'agtch_test', request: { input: 'fixture' },
        countFromResponse: false, stopOnTurn: false, verifyInputIds: false };
    const run = extra => observe(emit => runWorkspace('workspace-token-fixture', { ...invocation, ...extra }, emit,
        async (_url, init) => {
            calls++;
            assert.deepEqual(JSON.parse(init.body), invocation.request);
            return Response.json({ agent_trigger_run_id: 'apirun_fixture', conversation_url: 'https://chatgpt.com/c/fixture' }, { status: 202 });
        }));
    for (const extra of [{ markupFile: 'fixture.svg' }, { inputFile: 'fixture.txt' }, { outputFile: 'out.txt' }, { pollSeconds: 7 }]) {
        const result = await run(extra);
        assert.equal(result.exit, 1);
        assert.equal(result.last.dispatch, 'not-attempted');
    }
    assert.equal(calls, 0);
    assert.equal((await run({})).exit, 0);
    assert.equal(calls, 1);
});

test('model retrieve uses a read and verifies the returned model ID', async () => {
    const id = 'gpt-4o-mini';
    for (const [returned, exit] of [[id, 0], ['other-model', 1]]) {
        const client = await buildClient('fixture', sdkRoot, async (url, init) => {
            assert.equal(new URL(url).pathname, '/v1/models/' + id);
            assert.equal(init.method, 'GET');
            return Response.json({ object: 'model', id: returned, created: 0, owned_by: 'fixture' });
        });
        assert.equal((await observe(emit => runInvocation(client, { action: 'models.retrieve', id }, emit))).exit, exit);
    }
});

test('daily sharing expires at its UTC boundary while unrelated USD grants keep their validity', () => {
    const row = { checkedAt: '2026-10-26T00:59:00+01:00', validUntil: '2026-10-26T00:05:00Z',
        remaining: 100, source: 'fixture', available: true };
    function review(stamp, grant = false) {
        const unit = grant ? 'USD' : 'tokens';
        return fundingReview({ workload: 'platform', scope: { project: 'p', organization: 'o' },
            unit, estimatedAmount: 99, sharingEligible: true, modelGroup: 'g', observations: [{ ...row, unit,
                kind: grant ? 'platform-grant' : 'daily-sharing', scopeId: grant ? 'o' : 'p', modelGroup: 'g' }],
        }, Date.parse(stamp)).observations[0];
    }
    assert.equal(review('2026-10-25T23:59:59Z').estimateFits, true);
    assert.equal(review('2026-10-26T00:00:00Z').estimateFits, null);
    assert.equal(review('2026-10-26T00:00:00Z').freshnessReason, 'daily-utc-window-changed');
    assert.equal(review('2026-10-26T00:00:00Z', true).estimateFits, true);
});

test('discovery separates local jobs funding and external scan status from unrelated API routes', () => {
    for (const [query, expected] of [
        ['seznam lokálních checkpointů', 'jobs'], ['check credit balance for my project', 'funding'],
        ['check scan status in Defense Factory', 'defense-factory.status'], ['read latest saved result', 'result.read'],
        ['spočítej tokeny v zadání', 'responses.inputtokens'], ['find batch that has expired', 'batches.list'],
        ['restaurer une réponse en arrière-plan', 'responses.retrieve'], ['kolik mě tahle dávka bude stát', 'estimate'],
        ['read input token count for response', 'responses.inputtokens'], ['seznam modelů', 'models.list'],
    ]) assert.equal(discover(query).matches[0]?.action, expected, query);
    assert.deepEqual(discover('start a Defense Factory scan').matches, []);
});

test('verified Batch receipts expose refusal and empty output without changing identity verification', async t => {
    const dir = await mkdtemp(path.join(tmpdir(), 'legatus-batch-review-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    async function file(name, rows) {
        const text = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
        const filename = path.join(dir, name + '.jsonl');
        await writeFile(filename, text);
        return { path: filename, fileId: name, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') };
    }
    const input = await file('file-input', ['filled', 'refused', 'empty'].map(custom_id => ({ custom_id, method: 'POST',
        url: '/v1/responses', body: { model: 'gpt-4o-mini', input: 'fixture' } })));
    const output = await file('file-output', [[{ type: 'output_text', text: 'fixture' }], [{ type: 'refusal', refusal: 'fixture' }], null].map((content, i) => ({
        custom_id: ['filled', 'refused', 'empty'][i], error: null, response: { status_code: 200,
            body: { object: 'response', status: 'completed', output: content ? [{ type: 'message', content }] : [] } },
    })));
    const result = await verifyBatchArtifacts({ status: 'completed', endpoint: '/v1/responses', input_file_id: input.fileId,
        request_counts: { total: 3, completed: 3, failed: 0 } }, [{ ...output, type: 'output' }], undefined, input);
    assert.equal(result.state, 'input-ids-verified');
    assert.equal(result.observed.refusalResponses, 1);
    assert.equal(result.observed.emptyResponseOutputs, 1);
});
