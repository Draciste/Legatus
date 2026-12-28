import { requireProcess } from '../test-qualification.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildClient, runInvocation, runWorkspace } from '../openai-agents.mjs';
import { planBatchRecovery, verifyBatchArtifacts } from '../openai-batch-recovery.mjs';
import { fundingReview } from '../openai-funding.mjs';
import { trackResponseContent } from '../openai-stream-integrity.mjs';
import { discover, estimateWork } from '../openai-workbench.mjs';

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
    const output = text => [{ id: base.item_id, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] }];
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

test('stream binds terminal call identities and citations without rejecting ordinary state progress', () => {
    for (const [type, field] of [['function_call', 'arguments'], ['custom_tool_call', 'input']]) {
        const done = { id: 'tool_1', type, name: 'example', call_id: 'call_1', [field]: '{}', status: 'completed' };
        for (const [changes, reason] of [[{}, null], [{ call_id: 'call_2' }, 'stream-item-identity'],
            [{ name: 'other' }, 'stream-item-identity']]) {
            for (const resumed of [false, true]) {
                const track = trackResponseContent({resumed});
                if (!resumed) track.observe({type:'response.output_item.added', output_index:0, item:{...done, status:'in_progress', [field]:''}});
                track.observe({type:'response.output_item.done', output_index:0, item:done});
                const receipt = track.verify({status:'completed',output:[{...done,...changes}]});
                assert.equal(receipt.reason, reason ?? undefined);
                assert.equal(receipt.state, reason ? 'mismatch' : resumed ? 'partial' : 'observed-parts-match');
            }
        }
    }
    const annotation = { type: 'url_citation', url: 'https://example.test/one', title: 'source', start_index: 0, end_index: 4 };
    const part = { type: 'output_text', text: '日本🚀', annotations: [annotation] };
    const finished = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [part] };
    for (const [changed, reason, added = {}] of [[finished, undefined],
        [{ ...finished, role: 'user' }, 'stream-item-identity'],
        [{ ...finished, content: [{ ...part, annotations: [] }] }, 'stream-output-annotations-mismatch'],
        [finished, 'stream-item-identity', { id: 'different' }]]) {
        const track = trackResponseContent();
        track.observe({ type: 'response.output_item.added', output_index: 0, item: { ...finished, content: [], ...added } });
        track.observe({ type: 'response.content_part.done', output_index: 0, content_index: 0,
            item_id: finished.id, part });
        track.observe({ type: 'response.output_item.done', output_index: 0, item: finished });
        assert.equal(track.verify({ status: 'completed', output: [changed] }).reason, reason);
    }
});

test('SSE envelope and completed parts bind to terminal output and checkpoint recovery', async t => {
    const dir = await mkdtemp(path.join(tmpdir(), 'legatus-sse-witness-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const part = text => ({ type: 'output_text', text });
    const item = text => ({ id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [part(text)] });
    const response = { object: 'response', id: 'resp_fixture', status: 'completed', store: true, output: [item('Ž 日本🚀')] };
    const binding = { output_index: 0, content_index: 0, item_id: 'msg_1' };
    const typed = { type: 'response.output_text.delta', ...binding, delta: 'Ž 日本🚀' };
    const partDone = { type: 'response.content_part.done', ...binding, part: part('Ž 日本🚀') };
    const itemDone = { type: 'response.output_item.done', output_index: 0, item: item('Ž 日本🚀') };
    const cases = [
        ['valid', 'message', [typed, partDone, itemDone], response, null],
        ['no-delta', null, [], response, null],
        ['frame-error', 'error', [typed], response, 'stream_event_type_conflict'],
        ['frame-failed', 'response.failed', [typed], response, 'stream_event_type_conflict'],
        ['part', null, [typed, { ...partDone, part: part('different') }], response, 'stream-output-content-mismatch'],
        ['item', null, [{ ...itemDone, item: item('different') }], response, 'stream-output-content-mismatch'],
        ['missing', null, [partDone], { ...response, output: [] }, 'stream-output-part-missing'],
        ['index', null, [{ ...typed, content_index: undefined }], response, 'stream-content-event-shape'],
    ];
    for (const [label, eventName, content, terminal, issue] of cases) {
        const checkpointPath = path.join(dir, label + '.jsonl');
        const events = [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
            ...content, { type: 'response.completed', response: terminal }];
        const text = events.map((event, sequence_number) => {
            const name = sequence_number === events.length - 1 ? eventName : event.type;
            return (name ? 'event: ' + name + '\n' : '') + 'data: ' + JSON.stringify({ ...event, sequence_number }) + '\n\n';
        }).join('');
        const client = await buildClient('fixture', sdkRoot, async () => new Response(text, {
            headers: { 'content-type': 'text/event-stream' },
        }));
        const result = await observe(emit => runInvocation(client, { action: 'responses.create', checkpointPath,
            request: { model: 'gpt-4o-mini', input: 'fixture', stream: true, store: true } }, emit));
        assert.equal(result.exit, issue ? 1 : 0, label);
        const rows = (await readFile(checkpointPath, 'utf8')).trim().split('\n').map(JSON.parse);
        if (issue === 'stream_event_type_conflict') {
            assert.equal(result.last.localCode, issue);
            assert.deepEqual(result.last.receipt.streamTypeConflict, { eventName, jsonType: 'response.completed' });
            assert.ok(!rows.some(row => row.phase === 'terminal_event'));
        } else if (issue) {
            assert.equal(result.last.outcome, 'response-output-unverified');
            assert.equal(result.last.receipt.streamContentVerification.reason, issue);
            assert.equal(rows.at(-1).outcome, result.last.outcome);
            assert.equal(rows.at(-1).observedResponseOutcome, 'response.completed');
            assert.equal(result.rows.find(row => row.event?.type === 'response.completed').responseOutputVerification.state, 'unverified');
        } else {
            assert.equal(result.last.outcome, 'response.completed');
        }
    }
    const jobsEntry = fileURLToPath(new URL('../openai-jobs.ps1', import.meta.url));
    const jobs = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', jobsEntry, dir, '-WithNext'],
        { timeout: 30000, encoding: 'utf8', windowsHide: true });
    if (jobs.error?.code==='ENOENT' && process.env.LEGATUS_TEST_REQUIRE_POWERSHELL !== '1') {
        t.diagnostic('Skipped checkpoint recovery only. PowerShell 7 is unavailable.');
        return;
    }
    requireProcess(jobs, 'PowerShell SSE checkpoint recovery');
    const job = JSON.parse(jobs.stdout).find(row => path.basename(row.checkpoint) === 'part.jsonl');
    assert.ok(job, 'SSE checkpoint missing from the completed PowerShell inventory');
    assert.equal(job.outcome, 'response-output-unverified');
    assert.equal(job.remoteStatus, 'completed');
    assert.equal(job.next.id, response.id);
    assert.equal(job.next.category, 'review_response');
});

test('completed tool and refusal projections compare without executing tool input', () => {
    for (const [type, field, eventType] of [['function_call', 'arguments', 'function_call_arguments'],
        ['custom_tool_call', 'input', 'custom_tool_call_input']]) {
        const item = { type, id: 'tool_fixture', [field]: '{"chosen":"日本"}' };
        for (const text of [item[field], '{"chosen":"Ž"}']) {
            const content = trackResponseContent({ resumed: true });
            content.observe({ type: 'response.' + eventType + '.done', item_id: item.id, output_index: 0, [field]: item[field] });
            content.observe({ type: 'response.output_item.done', output_index: 0, item: { ...item, [field]: text } });
            const result = content.verify({ status: 'completed', output: [item] });
            assert.equal(result.state, text === item[field] ? 'partial' : 'mismatch');
        }
    }
    const refusal = trackResponseContent();
    refusal.observe({ type: 'response.content_part.done', output_index: 0, content_index: 0, item_id: 'm',
        part: { type: 'refusal', refusal: 'first' } });
    assert.equal(refusal.verify({ status: 'completed', output: [{ id: 'm', type: 'message',
        content: [{ type: 'refusal', refusal: 'second' }] }] }).state, 'mismatch');
});

test('buffered Responses distinguish role and item identity from terminal state', async () => {
    const message = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'výsledek' }] };
    for (const [output, reason, kinds] of [[[message], null, ['text']], [[{ ...message, role: 'user' }], 'output-message-role'],
        [[{ ...message, id: undefined }], 'output-item-id'], [[{ ...message, role: undefined }], 'output-message-role'],
        [[{ ...message, status: 'in_progress' }], 'output-item-status'], [[message, { ...message }], 'output-duplicate-item-id'],
        [[{ ...message, content: [] }], null, ['empty']],
        [[{ ...message, content: [{type:'output_text',text:' \u200b'}] }], null, ['empty']], [[], null, ['empty']]]) {
        const client = await buildClient('fixture', sdkRoot, async () => Response.json({
            object: 'response', id: 'resp_fixture', status: 'completed', store: false, model: 'dated-model', output,
        }));
        const result = await observe(emit => runInvocation(client, { action: 'responses.create',
            request: { model: 'friendly-alias', input: 'fixture' } }, emit));
        assert.equal(result.exit, reason ? 1 : 0);
        assert.equal(result.last.receipt.responseCompletion, reason ? 'review-required' : 'completed');
        assert.equal(result.last.receipt.responseOutputVerification.reason, reason ?? undefined);
        assert.deepEqual(result.last.receipt.responseOutputKinds, kinds);
        assert.deepEqual(result.last.receipt.modelIdentity, {
            requested: 'friendly-alias', reported: 'dated-model', state: 'different-identifier',
        });
    }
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
            body: { object: 'response', status: 'completed', output: content ? [{ id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed', content }] : [] } },
    })));
    const result = await verifyBatchArtifacts({ status: 'completed', endpoint: '/v1/responses', input_file_id: input.fileId, output_file_id: output.fileId,
        request_counts: { total: 3, completed: 3, failed: 0 } }, [{ ...output, type: 'output' }], undefined, input);
    assert.equal(result.state, 'input-ids-verified');
    assert.equal(result.observed.refusalResponses, 1);
    assert.equal(result.observed.emptyResponseOutputs, 1);
});

test('Batch completion uses endpoint evidence while byte and retry decisions stay independent', async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'legatus-batch-contract-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const msg = content => ({ id: 'msg_batch', type: 'message', role: 'assistant', status: 'completed', content: [content] });
    const response = output => ({ object: 'response', id: 'resp_ok', model: 'fixture', status: 'completed', output });
    const chat = {id:'chatcmpl_test',model:'fixture',object:'chat.completion',choices:[
        {index:0,finish_reason:'stop',message:{role:'assistant', status: 'completed',content:'output'}}]};
    const endpointCases = [
        ...[204,205,206,207,299].map(code=>['http-'+code, '/v1/responses', response([msg({type:'output_text',text:'ok'})]),
            'review-required',undefined,'nonfinalResponses',code]),
        ...Object.entries({approvalRequiredResponses:{type:'mcp_approval_request',id:'req_1'},
            failedToolResponses:{type:'mcp_call',status:'failed',error:'failure'},
            pendingToolResponses:{type:'code_interpreter_call',status:'in_progress'},
            unverifiedToolResponses:{type:'image_generation_call',status:'completed',result:null},
        }).map(([category,item])=>[category,'/v1/responses',response([msg({type:'output_text',text:'text'}),item]),
            'review-required',undefined,category]),
        ...Object.entries({different:{model:'other'},absent:{model:undefined},missingId:{id:undefined},
            wrongTotal:{usage:{prompt_tokens:2,completion_tokens:3,total_tokens:2}}
        }).map(([key,patch])=>['chat-'+key,'/v1/chat/completions',{...chat,...patch},'review-required',undefined,'unverifiedResponseBindings']),
        ['valid', '/v1/responses', response([msg({ type: 'output_text', text: '日本' })]), 'verified'],
        ...Object.entries({
            'effort-different': { reasoning: { effort: 'low' } },
            'model-unreported': { model: undefined },
            'alias-different': { model: 'fixture-2026' },
            'bad-usage': { usage: { input_tokens: 1, output_tokens: 2, total_tokens: 1 } },
            'missing-identity': { id: undefined },
            'error-conflict': { error: { code: 'server_error' } },
            'partial-conflict': { incomplete_details: { reason: 'max_output_tokens' } },
        }).map(([label, patch]) => [label, '/v1/responses',
            { ...response([msg({ type: 'output_text', text: '日本' })]), ...patch }, 'review-required',
            { model: 'fixture', ...(patch.reasoning ? { reasoning: { effort: 'high' } } : {}) }]),
        ['object', '/v1/responses', { object: 'list', data: [] }, 'review-required'],
        ['error-body', '/v1/responses', { error: { code: 'fixture' } }, 'review-required'],
        ['malformed', '/v1/responses', response([msg({ type: 'output_text', text: false })]), 'review-required'],
        ['refusal', '/v1/responses', response([msg({ type: 'refusal', refusal: 'fixture' })]), 'review-required'],
        ['empty', '/v1/responses', response([]), 'review-required'],
        ['pending', '/v1/responses', { ...response([]), status: 'in_progress' }, 'review-required'],
        ['response-nested-pending', '/v1/responses', response([{ ...msg({ type: 'output_text', text: '部分' }), status: 'in_progress' }]), 'review-required'],
        ['response-nested-empty', '/v1/responses', response([{ ...msg({ type: 'output_text', text: '' }), content: [] }]), 'review-required'],
        ['chat', '/v1/chat/completions', { id:'chatcmpl_fixture', model:'fixture', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop',
            message: { role: 'assistant', status: 'completed', content: 'Result' } }] }, 'verified'],
        ...['length','content_filter',null].map(reason => ['chat-'+reason, '/v1/chat/completions', { object: 'chat.completion', choices: [
            { index: 0, finish_reason: reason, message: { role: 'assistant', status: 'completed', content: 'Partial' } }] }, 'review-required']),
        ['chat-missing-choice', '/v1/chat/completions', { object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop',
            message: { role: 'assistant', status: 'completed', content: 'Result' } }] }, 'review-required', { model: 'fixture', n: 2 }],
        ...[[{}, 'invalidResponseOutputs'], [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"x":1}' } },
            'toolActionResponses']].map(([call, category]) => ['chat-'+category, '/v1/chat/completions', { object: 'chat.completion', choices: [
                { index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', status: 'completed', content: null, tool_calls: [call] } }] }, 'review-required', undefined, category]),
        ['embeddings', '/v1/embeddings', { object: 'list', model: 'fixture', usage: { prompt_tokens: 1, total_tokens: 1 }, data: [
            { object: 'embedding', index: 0, embedding: [0.031249999733763221, -0.5] },
        ] }, 'verified', { model: 'fixture', input: 'value', encoding_format: 'float', dimensions: 2 }],
        ...[[[1, 0], 'verified', 2, 'fixture'], [[0, 0], 'review-required', 2, 'fixture'],
            [[0], 'review-required', 2, 'fixture'], [[0, 1], 'review-required', 3, 'fixture'],
            [[0, 1], 'review-required', 2, 'foreign']].map(([indexes, expected, dimensions, model], i) =>
            ['vectors-'+i, '/v1/embeddings', { object: 'list', model, usage: { prompt_tokens: 2, total_tokens: 2 }, data: indexes.map(index =>
                ({ object: 'embedding', index, embedding: [0.125, -0.25] })) }, expected,
                { model: 'fixture', input: ['a','b'], dimensions, encoding_format: 'float' }]),
        ['moderation-short', '/v1/moderations', { id: 'modr_fixture', model: 'text-moderation-latest',
            results: [{ flagged: false, categories: {}, category_scores: {} }] }, 'review-required', { input: ['a','b'] }],
        ['image-size', '/v1/images/generations', { data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mOsMAoIYGBgYGBigAIAFF4BTnydIREAAAAASUVORK5CYII=' }] }, 'review-required', { size: '1024x1024' }],
        ['image-invalid', '/v1/images/generations', { data: [{ b64_json: 'bm90LWltYWdl' }] }, 'review-required'],
        ['image-reference', '/v1/images/generations', { data: [{ url: 'https://example.test/actual.png' }] }, 'not-assessed',
            { response_format: 'url' }, 'referenceResponseOutputs'],
        ['image-png', '/v1/images/generations', { data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mOsMAoIYGBgYGBigAIAFF4BTnydIREAAAAASUVORK5CYII=' }] }, 'verified', { output_format: 'png' }],
        ['future', '/v1/future/endpoint', { object: 'future', result: 'fixture' }, 'not-assessed'],
    ];
    for (const [label, endpoint, body, expected, request = { model: 'fixture' }, category, statusCode = 200] of endpointCases) {
        const outputDirectory = await mkdtemp(path.join(root, 'batch-'));
        const batch = { object: 'batch', id: 'batch_fixture', status: 'completed', endpoint, input_file_id: 'file-in',
            output_file_id: 'file-out', request_counts: { total: 1, completed: 1, failed: 0 } };
        const input = JSON.stringify({ custom_id: 'one', method: 'POST', url: endpoint, body: request }) + '\n';
        const output = JSON.stringify({ custom_id: 'one', response: { status_code: statusCode, body } }) + '\n';
        const calls = [];
        const client = await buildClient('fixture', sdkRoot, async (url, init) => {
            assert.equal(init.method, 'GET');
            const route = new URL(url).pathname;
            calls.push(route);
            return route.startsWith('/v1/batches/') ? Response.json(batch)
                : new Response(route.endsWith('/file-in/content') ? input : output);
        });
        const wait = await observe(emit => runInvocation(client, { action: 'batches.wait', id: batch.id,
            outputDirectory, verifyInputIds: true }, emit));
        assert.equal(wait.exit, expected === 'review-required' ? 1 : 0, label);
        assert.equal(wait.last.data.responseCompletion, expected, label);
        assert.equal(wait.last.data.artifactVerification.state, 'input-ids-verified', label);
        if (category) assert.equal(wait.last.data.artifactVerification.observed[category], 1, label);
        assert.equal(await readFile(wait.last.data.files[0].path, 'utf8'), output);
        assert.equal(calls.length, 3);
        const inputSourcePath = path.join(outputDirectory, 'input.jsonl');
        await writeFile(inputSourcePath, input);
        const data = { path: inputSourcePath, fileId: batch.input_file_id, bytes: Buffer.byteLength(input),
            sha256: createHash('sha256').update(input).digest('hex') };
        const plan = await planBatchRecovery({ wait: wait.last, input: { receipt: {
            action: 'files.content', requestedId: batch.input_file_id,
        }, data } });
        assert.equal(plan.tally.reviewOutput, expected === 'review-required' ? 1 : 0, label);
        assert.equal(plan.countsMatch, true);
        assert.equal(plan.canPublish, false);
        assert.equal(plan.submitted, false);
    }
});

test('TPM samples can rule out fit without establishing a peak and token amounts are discrete', () => {
    const now = Date.now(), model = 'fixture';
    const scope = { organization: 'org-fixture', project: 'proj-fixture' };
    const capacity = { ...scope, model, mode: 'standard', source: 'fixture',
        checkedAt: new Date(now - 1000).toISOString(), validUntil: new Date(now + 60000).toISOString(), tpm: 10, tpmUsed: 0 };
    function forecast(tokenCount, coverage) {
        return estimateWork({ model, scope, capacity, mode: 'standard', forecast: { inputTokens: 20, outputTokens: 10,
            multiStep: true, minuteWindows: [{ modelInputTokens: tokenCount, modelOutputTokens: 0 }],
            minuteWindowsCoverPeak: coverage } }).checks[0];
    }
    assert.equal(forecast(1).fitsEstimate, null);
    assert.equal(forecast(11).fitsEstimate, false);
    assert.equal(forecast(10, true).fitsEstimate, true);
    const common = { workload: 'platform', scope, observations: [] };
    assert.throws(() => fundingReview({ ...common, estimatedAmount: 0.5, unit: 'tokens' }), /Token estimates must be whole/);
    assert.doesNotThrow(() => fundingReview({ ...common, estimatedAmount: 0.5, unit: 'USD' }));
    assert.doesNotThrow(() => fundingReview({ ...common, estimatedAmount: 1, unit: 'tokens' }));
});

test('single request budgets and funding instants preserve source and precision across modes', () => {
    const at = Date.parse('2026-10-25T01:30:00Z');
    const row = {kind:'platform-grant', scopeId:'org-fixture', source:'platform', remaining:6, unit:'USD',
        checkedAt:'2026-10-25T02:25:00+01:00', validUntil:'2026-10-25T02:40:00+01:00'};
    const fund = expiresAt => fundingReview({workload:'platform', scope:{ organization:'org-fixture' },
        observations:[{...row,expiresAt}], estimatedAmount:5, unit:'USD'},at).observations[0];
    assert.equal(fund('2026-10-25T02:30:00.000000001+01:00').estimateFits,true);
    assert.equal(fund('2026-10-25T02:30:00.000000000+01:00').expired,true);
    assert.equal(fund('2026-10-25T02:30:00.999999999+02:00').expired,true);
    const common = { model:'model', scope:{ organization:'org-fixture', project:'project' },
        forecast:{ inputTokens:80, outputTokens:20, tpm:25 } };
    const estimate = (mode, sourceAction, tpm = 50) => estimateWork({ ...common, mode,
        capacity:{ ...common.scope, mode, model:common.model, tpm, tpmUsed:0, source:'test', sourceAction, sourceMethod:'POST',
            checkedAt:new Date(Date.now()-10000).toISOString(), validUntil:new Date(Date.now()+300000).toISOString() } });
    for (const mode of ['standard','priority','fast','flex']) {
        assert.equal(estimate(mode,'responses.create').checks[0].fitsEstimate,false);
        assert.equal(estimate(mode,'responses.create',100).checks[0].fitsEstimate,true);
    }
    for (const source of ['responses.misspelled','constructor','responses.inputtokens']) {
        assert.equal(estimate('standard',source,100).checks[0].fitsEstimate,null);
    }
    assert.equal(estimate('batch','responses.create').peakTpm.base,25);
});
