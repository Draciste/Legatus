import assert from 'node:assert/strict';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildClient, runInvocation } from '../openai-agents.mjs';

const sdk = fileURLToPath(new URL('../agents-sdk/', import.meta.url));
async function run(action, result, options = {}) {
    const oldExit = process.exitCode;
    try {
        process.exitCode = 0;
        const rows = [];
        let calls = 0;
        const client = await buildClient('fixture', sdk, async (url, options) => {
            calls++;
            if (options.body) await new Request(url, { ...options, duplex: 'half' }).arrayBuffer();
            return result instanceof Response ? result : Response.json(result);
        }, 'fixture-admin');
        await runInvocation(client, { action, ...options }, row => rows.push(row));
        return { exit: process.exitCode, calls, result: rows.at(-1) };
    } finally { process.exitCode = oldExit; }
}

test('cursor checks cover all item routes, including compatible nullable item IDs', async () => {
    for (const [action, id, request] of [
        ['sessions.items.list', 'sess_fixture', {}],
        ['sessions.subagents.items.list', 'sub_fixture', { session_id: 'sess_fixture' }],
        ['sessions.turns.items.list', 'turn_fixture', { session_id: 'sess_fixture' }],
        ['sessions.subagents.turns.items.list', 'turn_fixture', { session_id: 'sess_fixture', subagent_id: 'sub_fixture' }],
        ['responses.inputitems.list', 'resp_fixture', {}],
        ['conversations.items.list', 'conv_fixture', {}],
    ]) {
        const item = { type: 'message', id: 'msg_one', turn_id: 'turn_fixture', role: 'user', status: 'completed',
            content: [{ type: 'input_text', text: 'Fixture' }] };
        const list = (data, has_more = false) => ({ object: 'list', data, has_more,
            first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null });
        const invoke = (value, after) => run(action, value, { id, request: { ...request, ...(after ? { after } : {}) } });
        const first = await invoke(list([item], true));
        assert.equal(first.exit, 0, action);
        assert.equal(first.result.receipt.pagination.nextPage, item.id);
        const second = await invoke(list([{ ...item, id: 'msg_two' }]), item.id);
        assert.equal(second.exit, 0, action);
        assert.equal(second.result.receipt.pagination.state, 'complete');
        for (const [value, anchor] of [
            [{ ...list([item]), first_id: 'wrong' }], [{ ...list([item]), last_id: 'wrong' }],
            [list([item, item])], [list([item]), item.id], [list([{ ...item, type: undefined }])],
            [{ ...list([item]), object: 'page' }],
        ]) assert.equal((await invoke(value, anchor)).exit, 1, action);
        assert.equal((await invoke(list([]))).exit, 0, action);
        if (action.startsWith('sessions.')) {
            const nullable = await invoke(list([item, { ...item, id: null }], true));
            assert.equal(nullable.exit, 0, action);
            assert.equal(nullable.result.receipt.pagination.state, 'cursor-unavailable');
        }
    }
});

test('conversation retrieval, listing and creation honor item identity and message shape', async () => {
    const message = { type: 'message', id: 'msg_fixture', role: 'unknown', status: 'incomplete', content: [] };
    const retrieval = { id: message.id, request: { conversation_id: 'conv_fixture' } };
    assert.equal((await run('conversations.items.retrieve', message, retrieval)).exit, 0);
    for (const wrong of [{ id: 'msg_other' }, { conversation_id: 'conv_other' }, { status: 'invalid' }, { content: {} }]) {
        assert.equal((await run('conversations.items.retrieve', { ...message, ...wrong }, retrieval)).exit, 1);
    }
    const page = data => ({ object: 'list', data, has_more: false });
    const id = 'conv_fixture';
    const create = { id, request: { items: [{ role: 'user', content: 'Fixture' }] } };
    const stored = { ...message, role: 'user', content: [{ type: 'input_text', text: 'Fixture' }] };
    assert.equal((await run('conversations.items.create', page([stored]), create)).exit, 0);
    for (const data of [[null], [{ ...message, id: null }], [message, message], []]) {
        assert.equal((await run('conversations.items.create', page(data), create)).exit, 1);
    }
    const call = { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', status: 'completed',
        name: 'fixture', arguments: '{}' };
    const output = { type: 'function_call_output', id: 'fco_fixture', status: 'completed', output: 'Fixture' };
    const omitted = await run('conversations.items.list', page([output]), { id });
    assert.equal(omitted.exit, 0);
    assert.equal(omitted.result.receipt.conversationItems.outputsWithoutCallId, 1);
    const unknown = await run('conversations.items.list', page([{ type: 'future_item', id: 'future_fixture' }]), { id });
    assert.equal(unknown.exit, 0);
    assert.deepEqual(unknown.result.receipt.conversationItems, { verification: 'partial', uncheckedTypes: ['future_item'] });
    for (const bad of [{ ...call, id: null }, { ...call, status: 'wrong' }, { ...output, call_id: 17 },
        { ...stored, content: [{ type: 'input_file', file_id: 17 }] },
        { ...stored, content: [{ type: 'input_image', detail: false, image_url: 'https://example.test/image' }] }]) {
        assert.equal((await run('conversations.items.list', page([bad]), { id })).exit, 1);
    }
    for (const attachment of [{ type: 'input_file', file_id: 'file_fixture' },
        { type: 'input_image', detail: 'original', file_id: null, image_url: 'https://example.test/image' },
        { type: 'computer_screenshot', file_id: 'file_fixture', image_url: null, detail: 'auto' }]) {
        assert.equal((await run('conversations.items.retrieve', { ...stored, content: [attachment] }, retrieval)).exit, 0);
    }
    const submitOutput = { id, request: { items: [{ type: 'function_call_output', call_id: 'call_fixture', output: 'Fixture' }] } };
    assert.equal((await run('conversations.items.create', page([{ ...output, call_id: 'call_fixture' }]), submitOutput)).exit, 0);
    for (const reply of [output, { ...output, call_id: 'call_other' }, stored,
        { ...output, call_id: 'call_fixture', output: 'Other result' }]) {
        const mismatch = await run('conversations.items.create', page([reply]), submitOutput);
        assert.equal(mismatch.exit, 1);
        assert.equal(mismatch.result.outcomeUnconfirmed, true);
        assert.equal(mismatch.result.receipt.conversationItems.verification, 'mismatch');
    }
    const referenced = { id, request: { items: [{ id: stored.id }] } };
    assert.equal((await run('conversations.items.create', page([stored]), referenced)).exit, 0);
    assert.equal((await run('conversations.items.create', page([{ ...stored, id: 'msg_other' }]), referenced)).exit, 1);
    assert.equal((await run('conversations.items.list', page([]), { id })).exit, 0);
});

test('conversation write verifies lossless arguments and inline attachments', async () => {
    const go = (input, output) => run('conversations.items.create', { object: 'list', data: [output], has_more: false },
        { id: 'conv_fixture', request: { items: [input] } });
    const call = { type: 'function_call', call_id: 'call_fixture', name: 'fixture',
        arguments: '{"id":9007199254740993,"levels":[1,2]}' };
    const stored = { ...call, id: 'fc_fixture', status: 'completed' };
    const normalized = { ...stored, arguments: '{ "levels": [1e0,2], "id": 9007199254740993.0 }' };
    assert.equal((await go(call, normalized)).exit, 0);
    for (const args of ['{"id":9007199254740992,"levels":[1,2]}', '{"id":9007199254740993,"levels":[2,1]}']) {
        assert.equal((await go(call, { ...stored, arguments: args })).exit, 1);
    }
    const file = { type: 'input_file', file_data: 'data:text/plain;base64,SGVsbG8=' };
    const message = content => ({ type: 'message', role: 'user', content: [content] });
    const item = content => ({ ...message(content), id: 'msg_fixture', status: 'completed' });
    assert.equal((await go(message(file), item({ ...file, file_data: 'SGVsbG8' }))).exit, 0);
    assert.equal((await go(message(file), item({ ...file, file_data: 'V29ybGQ=' }))).exit, 1);
    const converted = await go(message(file), item({ type: 'input_file', file_id: 'file_fixture' }));
    assert.equal(converted.exit, 1);
    assert.equal(converted.result.receipt.conversationItems.correlation, 'partial');
    assert.equal(converted.result.data.data[0].content[0].file_id, 'file_fixture');
});

test('session event acknowledgements distinguish dispatch, HTTP status and the response body', async () => {
    const action = 'sessions.events.create';
    const id = 'sess_fixture';
    const request = { events: [] };
    const accepted = await run(action, new Response(null, { status: 202 }), { id, request });
    assert.equal(accepted.calls, 1);
    assert.equal(accepted.exit, 0);
    assert.equal(accepted.result.receipt.eventAcceptance, 'accepted');
    for (const value of [new Response(null, { status: 200 }), Response.json({ object: 'unrelated' }, { status: 202 })]) {
        const unexpected = await run(action, value, { id, request });
        assert.equal(unexpected.calls, 1);
        assert.equal(unexpected.exit, 1);
        assert.notEqual(unexpected.result.receipt.eventAcceptance, 'accepted');
        assert.equal(unexpected.result.outcomeUnconfirmed, true);
    }
    const invalid = await run(action, null, { id, request: { events: 'wrong' } });
    assert.equal(invalid.exit, 1);
    assert.equal(invalid.calls, 0);
});

test('multipart direct completion retains the observed File identity when metadata disagree', async () => {
    const options = { id: 'upload_fixture', request: { part_ids: ['part_fixture'] } };
    const file = { object: 'file', id: 'file-fixture', filename: 'original.txt', purpose: 'assistants', bytes: null };
    const result = { object: 'upload', id: options.id, status: 'completed', bytes: 8, filename: file.filename,
        purpose: file.purpose, file };
    const accepted = await run('uploads.complete', result, options);
    assert.equal(accepted.exit, 0);
    assert.equal(accepted.result.receipt.fileId, file.id);
    for (const invalidId of [[file.id], 'file-' + 'a'.repeat(252)]) {
        const invalid = await run('uploads.complete', { ...result, file: { ...file, id: invalidId } }, options);
        assert.equal(invalid.exit, 1);
        assert.equal(invalid.result.receipt.observedFileId, undefined);
    }
    for (const diff of [{ filename: 'wrong.txt' }, { purpose: 'vision' }, { bytes: 7 }]) {
        const mismatch = await run('uploads.complete', { ...result, file: { ...file, ...diff } }, options);
        assert.equal(mismatch.exit, 1);
        assert.equal(mismatch.result.receipt.observedFileId, file.id);
        assert.equal(mismatch.result.receipt.fileId, undefined);
    }
});

test('transcript timing checks preserve overlap and distinguish missing annotations from invalid ones', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'legatus-transcript-'));
    try {
        const action = 'audio.transcriptions.create';
        const inputFile = join(folder, 'fixture.wav');
        const header = Buffer.from('52494646247d000057415645666d74201000000001000100803e0000007d00000200100064617461007d0000', 'hex');
        await writeFile(inputFile, Buffer.concat([header, Buffer.alloc(32000)]));
        const segment = { start: 0, end: 1, text: 'Fixture', id: 'seg_a', speaker: 'A', type: 'transcript.text.segment' };
        const response = { text: 'Fixture', duration: 1 };
        const diarized = { inputFile, request: { model: 'gpt-4o-transcribe-diarize', response_format: 'diarized_json',
            chunking_strategy: 'auto' } };
        for (const [segments, expected] of [[[], 0], [[segment, { ...segment, id: 'seg_b', start: 0.5 }], 0],
            [[segment, { ...segment, start: 0.5 }], 1], [[{ ...segment, end: 1.01 }], 1]]) {
            const observed = await run(action, { ...response, segments }, diarized);
            assert.equal(observed.calls, 1);
            assert.equal(observed.exit, expected);
        }
        const verbose = { inputFile, request: { model: 'whisper-1', response_format: 'verbose_json' } };
        const requestedWords = { ...verbose, request: { ...verbose.request, timestamp_granularities: ['word'] } };
        const requestedSegments = { ...verbose, request: { ...verbose.request, timestamp_granularities: ['segment'] } };
        const transcript = { ...response, language: 'english' };
        assert.equal((await run(action, transcript, requestedWords)).exit, 1);
        assert.equal((await run(action, { ...transcript, words: [] }, requestedWords)).exit, 0);
        assert.equal((await run(action, transcript, requestedSegments)).exit, 1);
        assert.equal((await run(action, { ...transcript, segments: [] }, requestedSegments)).exit, 0);
        for (const [words, expected] of [[undefined, 0], [[{ start: 0, end: 1.0009, word: 'Fixture' }], 0],
            [[{ start: 0, end: 1.01, word: 'Fixture' }], 1]]) {
            const observed = await run(action, { ...response, language: 'english', words }, verbose);
            assert.equal(observed.calls, 1);
            assert.equal(observed.exit, expected);
        }
    } finally { await rm(folder, { recursive: true, force: true }); }
});

test('vector search and embeddings verify the content before releasing it to consumers', async () => {
    const hit = { file_id: 'file-test', filename: 'fixture.txt', score: 1,
        content: [{ type: 'text', text: 'A visible passage' }] };
    const search = (data, has_more = false) => run('vectorstores.search',
        { object: 'vector_store.search_results.page', data, has_more, next_page: has_more ? 'opaque' : null },
        { id: 'vs_test', request: { query: 'word' } });
    assert.equal((await search([])).exit, 0);
    assert.equal((await search([hit, { ...hit, score: 0 }])).exit, 0);
    assert.equal((await search([hit], true)).result.receipt.pagination.state, 'cursor-unavailable');
    assert.equal((await search([{ ...hit, score: 1.01 }])).exit, 1);
    assert.equal((await search([{ ...hit, content: [{ type: 'text', text: 10 }] }])).exit, 1);
    const embed = (vectors, request) => run('embeddings.create', { object: 'list', model: 'text-embedding-3-small',
        usage: { prompt_tokens: 3, total_tokens: 3 },
        data: vectors.map((embedding, index) => ({ object: 'embedding', index, embedding })) },
        { request: { input: vectors.map(() => 'check'), ...request } });
    const base64 = 'AACAPwAAAEA=';
    assert.equal((await embed([base64], { dimensions: 2, encoding_format: 'base64' })).exit, 0);
    assert.equal((await embed([base64], {})).exit, 0);
    for (const vectors of [[base64], [[1, 2]]]) {
        const matched = await embed(vectors, { model: 'text-embedding-3-small' });
        assert.equal(matched.exit, 0);
        const mismatch = await embed(vectors, { model: 'text-embedding-3-large' });
        assert.equal(mismatch.exit, 1);
        assert.equal(mismatch.result.receipt.embeddingModel.reported, 'text-embedding-3-small');
    }
    assert.equal((await embed([[1, 2]], { dimensions: 2, encoding_format: 'float' })).exit, 0);
    for (const [vectors, options] of [
        [[[1]], { dimensions: 2 }], [[base64], { encoding_format: 'float' }], [[[1, 2], [1]], {}],
        [[[1, 2], base64], {}], [['AA=='], {}], [['AAABf4A='], {}], [['AADAfw=='], {}],
    ]) assert.equal((await embed(vectors, options)).exit, 1);
});

test('inline media preserves partial results and unknown Responses preserve raw state', async () => {
    const image = { b64_json: 'YQ==' };
    const partial = await run('images.generate', { data: [image] }, { request: { n: 2 } });
    assert.equal(partial.exit, 1);
    assert.deepEqual(partial.result.data.data, [image]);
    assert.equal(partial.result.receipt.imageOutput.completion, 'partial');
    assert.equal((await run('images.generate', { data: [{ b64_json: 'YR==' }] })).exit, 1);
    assert.equal((await run('images.generate', { data: [{ b64_json: 'YWE\n' }] })).exit, 1);
    assert.equal((await run('images.generate', { data: [{ url: 'https://example.com/artifact.png' }] },
        { request: { response_format: 'url' } })).exit, 0);
    const explicit = { request: { output_format: 'svg' } };
    const different = await run('images.generate', { output_format: 'png', data: [image] }, explicit);
    const invalidBytes = await run('images.generate', { output_format: 'svg', data: [image] }, explicit);
    for (const mismatch of [different, invalidBytes]) {
        assert.equal(mismatch.exit, 1);
        assert.equal(mismatch.result.receipt.imageOutput.formatVerification, 'mismatch');
        assert.deepEqual(mismatch.result.data.data, [image]);
    }
    for (const [status, exit] of [['queued', 0], ['completed', 0], ['new_state', 1]]) {
        const observed = await run('responses.retrieve', { object: 'response', id: 'resp_fixture', status, output: [] },
            { id: 'resp_fixture' });
        assert.equal(observed.exit, exit);
        assert.equal(observed.result.data.status, status);
        assert.equal(observed.result.receipt.resourceStatus, exit ? undefined : status);
        assert.equal(observed.result.receipt.resourceStatusClassification, exit ? 'unknown' : undefined);
    }
});

test('typed write acknowledgements keep dispatch separate from the confirmed effect', async () => {
    for (const [action, id, object] of [
        ['responses.delete', 'resp_fixture', 'response.deleted'],
        ['containers.delete', 'cntr_fixture', 'container.deleted'],
    ]) {
        const receipt = { id, object, deleted: true };
        assert.equal((await run(action, receipt, { id })).exit, 0);
        assert.equal((await run(action, new Response(null, { status: 204 }), { id })).exit, 0);
        for (const response of [{ ...receipt, deleted: false }, { id, object }, { ...receipt, object: 'unrelated' }]) {
            const rejected = await run(action, response, { id });
            assert.equal(rejected.calls, 1);
            assert.equal(rejected.exit, 1);
            assert.equal(rejected.result.outcomeUnconfirmed, true);
        }
    }
    for (const action of ['containers.create', 'containers.retrieve']) {
        const id = 'cntr_fixture';
        const args = action.endsWith('retrieve') ? { id } : { request: { name: 'fixture' } };
        assert.equal((await run(action, { object: 'container', id }, args)).exit, 0);
        assert.equal((await run(action, { object: 'unrelated', id }, args)).exit, 1);
    }

    const action = 'environments.files.create';
    const id = 'env_fixture';
    const request = { path: '/workspace/žluť.txt', data: 'xbw=', type: 'inline' };
    const result = { object: 'agent.environment.file', environment_id: id, path: request.path, size_bytes: 2 };
    assert.equal((await run(action, result, { id, request })).exit, 0);
    for (const patch of [{ environment_id: 'env_other' }, { path: '/workspace/other.txt' },
        { size_bytes: 1 }, { object: 'unrelated' }]) {
        assert.equal((await run(action, { ...result, ...patch }, { id, request })).exit, 1);
    }
    assert.equal((await run(action, { ...result, size_bytes: 0 }, { id, request: { ...request, data: '' } })).exit, 0);
    assert.equal((await run(action, { ...result, size_bytes: 100 },
        { id, request: { path: request.path, file_id: 'file_fixture', type: 'file_id' } })).exit, 0);
    const invalid = await run(action, result, { id, request: { ...request, path: '/outside/file.txt' } });
    assert.equal(invalid.calls, 0);
});

test('JSON and SSE keep unusable outputs and usage visible without certifying them', async () => {
    const call = { type: 'function_call', call_id: 'call_fixture', name: 'fixture', arguments: '{"number":9007199254740993}' };
    const usage = { input_tokens: 10, output_tokens: 3, total_tokens: 13,
        input_tokens_details: { cached_tokens: 3, cache_write_tokens: 6,
            cache_write_tokens_details: { ttl_30m_tokens: 2, ttl_12h_tokens: 4 } },
        output_tokens_details: { reasoning_tokens: 1 } };
    const custom = { type: 'custom_tool_call', call_id: 'call_custom', name: 'fixture', input: 'ordinary text, not JSON' };
    const base = { id: 'resp_fixture', object: 'response', status: 'completed', output: [call], usage };
    const cases = [
        [base],
        [{ ...base, output: [custom] }],
        [{ ...base, output: [{ ...custom, input: '' }] }],
        [{ ...base, output: [{ ...custom, input: undefined }] }, 'responseOutputVerification', 'output-custom-tool-call-fields'],
        [{ ...base, output: [{ ...custom, call_id: undefined }] }, 'responseOutputVerification', 'output-custom-tool-call-fields'],
        [{ ...base, output: [call, { ...custom, call_id: call.call_id }] }, 'responseOutputVerification', 'output-duplicate-call-id'],
        [{ ...base, output: [{ ...call, call_id: null }] }, 'responseOutputVerification', 'output-function-call-fields'],
        [{ ...base, output: [{ ...call, arguments: '[]' }] }, 'responseOutputVerification', 'output-function-call-arguments'],
        [{ ...base, output: [call, call] }, 'responseOutputVerification', 'output-duplicate-call-id'],
        [{ ...base, usage: { ...usage, total_tokens: 9 } }, 'responseUsageVerification', 'token-total'],
        [{ ...base, usage: { ...usage, output_tokens_details: { reasoning_tokens: 4 } } }, 'responseUsageVerification', 'token-detail-count'],
        [{ ...base, usage: { ...usage, input_tokens_details: { ...usage.input_tokens_details, cached_tokens: 5 } } },
            'responseUsageVerification', 'cache-read-write-total'],
    ];
    for (const [body, key, reason] of cases) {
        const direct = await run('responses.retrieve', body, { id: base.id });
        const events = [
            { type: 'response.created', sequence_number: 0, response: { id: base.id, object: 'response', status: 'in_progress' } },
            { type: 'response.completed', sequence_number: 1, response: body },
        ];
        const sse = new Response(events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''),
            { headers: { 'content-type': 'text/event-stream' } });
        const streamed = await run('responses.create', sse, { request: { model: 'fixture', input: 'fixture', stream: true } });
        const beta = await run('responses.multiagent.retrieve', body, { id: base.id });
        for (const result of [direct, streamed, beta]) {
            assert.equal(result.exit, key ? 1 : 0, (reason ?? 'valid response') + ': ' + JSON.stringify(result.result.receipt?.streamIntegrity ?? result.result.stage));
            if (key) assert.equal(result.result.receipt[key].reason, reason);
            if (key === 'responseUsageVerification') assert.equal(result.result.receipt.usage, undefined);
        }
        assert.deepEqual(direct.result.data.output, JSON.parse(JSON.stringify(body.output)));
        assert.deepEqual(streamed.result.receipt.responseOutputVerification, direct.result.receipt.responseOutputVerification);
    }
    const compact = { object: 'response.compaction', id: 'resp_compact',
        output: [{ type: 'compaction', encrypted_content: 'opaque-fixture' }] };
    const request = { model: 'fixture', input: 'fixture' };
    assert.equal((await run('responses.compact', { ...compact, usage }, { request })).exit, 0);
    assert.equal((await run('responses.compact', compact, { request })).result.receipt.responseUsageVerification.reason, 'usage-missing');
    for (const content of [undefined, '', '  ', 12]) {
        const input = [{ type: 'compaction', encrypted_content: content }];
        const wire = JSON.parse(JSON.stringify(input));
        const result = await run('responses.compact', { ...compact, output: wire, usage }, { request });
        assert.equal(result.exit, 1);
        assert.deepEqual(result.result.data.output, wire);
        assert.equal(result.result.receipt.responseOutputVerification.reason, 'output-compaction-content');
        for (const action of ['responses.create', 'responses.multiagent.create', 'responses.compact', 'responses.inputtokens']) {
            const blocked = await run(action, {}, { request: { ...request, input: wire } });
            assert.equal(blocked.calls, 0, action);
            assert.equal(blocked.result.dispatch, 'not-attempted', action);
        }
    }
    const reused = await run('responses.create', base, { request: { ...request, input: compact.output } });
    assert.equal(reused.exit, 0);
    assert.equal(reused.calls, 1);
    assert.equal((await run('responses.compact', { ...compact, output: [], usage }, { request }))
        .result.receipt.responseOutputVerification.reason, 'output-compaction-sequence');
});

test('admin rows and vector search hits honor their request scope', async () => {
    const page = row => ({ object: 'page', has_more: false,
        data: [{ object: 'bucket', start_time: 86400, end_time: 172800, results: [row] }] });
    const admin = { request: { start_time: 86400, project_ids: ['proj_fixture'], group_by: ['project_id'] } };
    const count = { object: 'organization.usage.completions.result', project_id: 'proj_fixture',
        input_tokens: 1, output_tokens: 2, num_model_requests: 1 };
    const cost = { object: 'organization.costs.result', project_id: null, amount: { value: -0.2, currency: 'usd' } };
    for (const [action, good, patch] of [
        ['admin.usage.completions', count, { input_tokens: -1 }],
        ['admin.usage.costs', cost, { amount: { value: '0.2', currency: 'usd' } }],
    ]) {
        assert.equal((await run(action, page(good), admin)).exit, 0);
        for (const changed of [patch, { project_id: 'proj_other' }, { object: 'unrelated' }]) {
            assert.equal((await run(action, page({ ...good, ...changed }), admin)).exit, 1);
        }
    }

    const hit = { file_id: 'file_fixture', filename: 'fixture.txt', score: 0.75,
        attributes: { year: 2026, tag: 'en' }, content: [{ type: 'text', text: 'Example' }] };
    const search = data => run('vectorstores.search', { object: 'vector_store.search_results.page', has_more: false, data },
        { id: 'vs_fixture', request: { query: 'fixture', max_num_results: 1, ranking_options: { score_threshold: 0.75 },
            filters: { type: 'and', filters: [{ type: 'gte', key: 'year', value: 2025 },
                { type: 'in', key: 'tag', value: ['cs', 'en'] }] } } });
    assert.equal((await search([hit])).exit, 0);
    for (const hits of [[hit, hit], [{ ...hit, score: 0.5 }], [{ ...hit, attributes: { ...hit.attributes, tag: 'de' } }]]) {
        assert.equal((await search(hits)).result.receipt.searchVerification.state, 'mismatch');
    }
    const absent = await search([{ ...hit, attributes: { tag: 'en' } }]);
    assert.equal(absent.exit, 1);
    assert.equal(absent.result.receipt.searchVerification.reason, 'filter-evidence-unavailable');
});

function stereoWave(channels) {
    const alignment = 2 * channels;
    const wave = Buffer.alloc(44 + alignment);
    wave.write('RIFF', 0);
    wave.writeUInt32LE(wave.length - 8, 4);
    wave.write('WAVEfmt ', 8);
    wave.writeUInt32LE(16, 16);
    wave.writeUInt16LE(1, 20);
    wave.writeUInt16LE(channels, 22);
    wave.writeUInt32LE(24000, 24);
    wave.writeUInt32LE(24000 * alignment, 28);
    wave.writeUInt16LE(alignment, 32);
    wave.writeUInt16LE(16, 34);
    wave.write('data', 36);
    wave.writeUInt32LE(alignment, 40);
    return wave;
}

test('Live recording verifies stereo WAV while generic files preserve bytes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'legatus-recording-'));
    try {
        for (const [name, body, accepted] of [['stereo', stereoWave(2), true], ['mono', stereoWave(1), false],
            ['nonwave', Buffer.from('ordinary non-audio bytes'), false]]) {
            const outputFile = join(dir, name + '.wav');
            const received = await run('live.sessions.downloadrecording',
                new Response(body, { headers: { 'content-type': 'audio/wav' } }), { id: 'live_fixture', outputFile });
            assert.equal(received.calls, 1);
            assert.equal(received.exit, accepted ? 0 : 1);
            if (accepted) {
                assert.equal(received.result.data.media.channels, 2);
                assert.deepEqual(await readFile(outputFile), body);
            } else await assert.rejects(lstat(outputFile), { code: 'ENOENT' });
        }
        const outputFile = join(dir, 'data.bin');
        const body = Buffer.from('ordinary bytes');
        const generic = await run('files.content', new Response(body), { id: 'file_fixture', outputFile });
        assert.equal(generic.exit, 0);
        assert.deepEqual(await readFile(outputFile), body);
    } finally { await rm(dir, { recursive: true, force: true }); }
});
