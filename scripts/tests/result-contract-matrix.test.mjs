import assert from 'node:assert/strict';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildClient, runInvocation } from '../openai-agents.mjs';
import { estimateWork } from '../openai-workbench.mjs';

const sdk = fileURLToPath(new URL('../agents-sdk/', import.meta.url));
async function run(action, result, options = {}) {
    const oldExit = process.exitCode;
    try {
        process.exitCode = 0;
        const rows = [];
        let calls = 0, sent;
        const client = await buildClient('fixture', sdk, async (url, options) => {
            calls++;
            const request = new Request(url, { ...options, duplex: 'half' });
            sent = { url: new URL(request.url), method: request.method };
            if (options.body) {
                if (request.headers.get('content-type')?.startsWith('application/json')) sent.body = await request.json();
                else if (request.headers.get('content-type')?.startsWith('multipart/form-data')) {
                    sent.timing = (await request.formData()).getAll('timestamp_granularities[]');
                } else await request.arrayBuffer();
            }
            return result instanceof Response ? result : Response.json(result);
        }, 'fixture-admin');
        await runInvocation(client, { action, ...options }, row => rows.push(row));
        return { exit: process.exitCode, calls, sent, result: rows.at(-1) };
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
        const two = list([item, { ...item, id: 'msg_two' }], true);
        for (const limit of [1, 2]) {
            const outcome = await run(action, two, { id, request: { ...request, limit } });
            assert.equal(outcome.sent.url.searchParams.get('limit'), String(limit), action);
            assert.equal(outcome.exit, limit === 1 ? 1 : 0, action);
            assert.equal(outcome.result.receipt.pagination.nextPage, limit === 1 ? undefined : 'msg_two', action);
            assert.deepEqual(outcome.result.data, two);
        }
        if (action.startsWith('sessions.')) {
            const nullable = await invoke(list([item, { ...item, id: null }], true));
            assert.equal(nullable.exit, 0, action);
            assert.equal(nullable.result.receipt.pagination.state, 'cursor-unavailable');
        }
    }
});

test('Admin interval checks preserve raw overlapping pages and distinguish group totals', async () => {
    for (const [action, row] of [
        ['admin.usage.completions', { object: 'organization.usage.completions.result', input_tokens: 10,
            input_cached_tokens: 3, input_cache_write_tokens: 2, input_uncached_tokens: 5, output_tokens: 1, num_model_requests: 1 }],
        ['admin.usage.costs', { object: 'organization.costs.result', amount: { value: 1, currency: 'usd' } }],
    ]) {
        const options = { request: { start_time: 0, end_time: 20 } };
        const bucket = (start_time, end_time, result = row) => ({ object: 'bucket', start_time, end_time, results: [result] });
        for (const [intervals, expected] of [
            [[bucket(10, 20), bucket(0, 10)], 0], [[bucket(0, 5), bucket(10, 20)], 0],
            [[bucket(0, 10), bucket(0, 10)], 1], [[bucket(5, 15), bucket(0, 10)], 1],
        ]) {
            const actual = await run(action, { object: 'page', data: intervals, has_more: true, next_page: 'cursor' }, options);
            assert.equal(actual.exit, expected);
            assert.deepEqual(actual.result.data.data, intervals);
            assert.equal(actual.result.receipt.pagination.nextPage, expected ? undefined : 'cursor');
        }
        if (action === 'admin.usage.costs') continue;
        for (const [patch, expected] of [[{ input_uncached_tokens: 11 }, 1], [{ input_uncached_tokens: 4 }, 1],
            [{ input_uncached_tokens: undefined }, 0], [{ input_cache_write_tokens: undefined, input_uncached_tokens: 6 }, 0]]) {
            const actual = await run(action, { object: 'page', has_more: false, data: [bucket(0, 10, { ...row, ...patch })] }, options);
            assert.equal(actual.exit, expected);
        }
    }
});

test('create, read, list, and wait distinguish malformed metadata from valid partial results', async () => {
    const file = { id: 'file-fixture', object: 'file', filename: 'fixture.txt', bytes: 8, purpose: 'user_data', created_at: 1 };
    const page = value => ({ object: 'list', data: [value], has_more: false });
    for (const [update, expected] of [[{}, 0], [{ bytes: null }, 0], [{ bytes: -1 }, 1], [{ bytes: '8' }, 1],
        [{ filename: 42 }, 1], [{ filename: undefined }, 1], [{ purpose: undefined }, 1],
        [{ bytes: undefined }, 1], [{ created_at: '1' }, 1], [{ created_at: undefined }, 1]]) {
        assert.equal((await run('files.retrieve', { ...file, ...update }, { id: file.id })).exit, expected);
        assert.equal((await run('files.list', page({ ...file, ...update }))).exit, expected);
    }
    const folder = await mkdtemp(join(tmpdir(), 'legatus-file-metadata-'));
    try {
        const inputFile = join(folder, file.filename);
        await writeFile(inputFile, 'fixture!');
        for (const [update, expected] of [[{}, 0], [{ bytes: null }, 0], [{ filename: undefined }, 1],
            [{ purpose: undefined }, 1], [{ bytes: undefined }, 1], [{ created_at: '1' }, 1]]) {
            const created = await run('files.create', { ...file, ...update }, { inputFile, request: { purpose: file.purpose } });
            assert.equal(created.exit, expected);
            assert.equal(created.result.receipt.observedFileId, file.id);
        }
    } finally { await rm(folder, { recursive: true, force: true }); }
    const create = { input_file_id: file.id, completion_window: '24h', endpoint: '/v1/responses' };
    const batch = { ...create, id: 'batch_fixture', object: 'batch', status: 'completed' };
    for (const [counts, expected] of [[{ total: 3, completed: 3, failed: 0 }, 0], [undefined, 0],
        [{ total: 3, completed: 2, failed: 2 }, 1], [{ total: 3, completed: 3, failed: -1 }, 1],
        [{ total: 3, completed: '3', failed: 0 }, 1]]) {
        const reply = { ...batch, request_counts: counts };
        assert.equal((await run('batches.retrieve', reply, { id: batch.id })).exit, expected);
        assert.equal((await run('batches.list', page(reply))).exit, expected);
        assert.equal((await run('batches.create', { ...reply, status: 'validating' }, { request: create })).exit, expected);
        const waited = await run('batches.wait', reply, { id: batch.id });
        assert.equal(waited.result.data.outcome, expected || !counts ? 'review-required' : 'completed');
    }
    const pending = { ...batch, status: 'validating', request_counts: { total: 3, completed: 0, failed: 0 } };
    assert.equal((await run('batches.retrieve', pending, { id: batch.id })).exit, 0);
    assert.equal((await run('batches.retrieve', { ...pending, status: 'completed' }, { id: batch.id })).exit, 1);
});

test('Responses event usage is checked before decimal rounding can reach Workbench', async () => {
    for (const [input, expected] of [['7', 0], ['7.0', 0], ['7e0', 0], ['7.1', 1], ['7.0000000000000001', 1]]) {
        const terminal = `{"id":"resp_fixture","object":"response","status":"completed","output":[],"usage":{"input_tokens":${input},"output_tokens":2,"total_tokens":9}}`;
        const raw = 'event: response.created\r\ndata: {"type":"response.created","sequence_number":0,"response":{"id":"resp_fixture","object":"response","status":"in_progress"}}\r\n\r\n' +
            `event: response.completed\r\ndata: {"type":"response.completed","sequence_number":1,\r\ndata: "response":${terminal}}\r\n\r\n`;
        const buffered = await run('responses.retrieve', new Response(terminal, { headers: { 'content-type': 'application/json' } }), { id: 'resp_fixture' });
        const streamed = await run('responses.create', new Response(raw, { headers: { 'content-type': 'text/event-stream' } }),
            { request: { model: 'fixture', input: 'Fixture', stream: true } });
        for (const result of [buffered, streamed]) {
            const receipt = result.result.receipt;
            assert.equal(result.exit, expected);
            assert.equal(receipt.responseUsageVerification.state, expected ? 'unverified' : 'verified');
            const estimate = estimateWork({ model: 'fixture', mode: 'standard', forecast: { inputTokens: 7, outputTokens: 2 }, usage: receipt.usage });
            assert.equal(estimate.observedTokens?.input ?? null, expected ? null : 7);
        }
    }
});

test('SSE keeps valid prefix and rejects damaged bytes before delivery on both SDK routes', async () => {
    const response = { type: 'response.created', sequence_number: 0,
        response: { id: 'resp_fixture', object: 'response', status: 'in_progress' } };
    const session = { type: 'agent.session.created', event_id: 'evt_created', session_id: 'sess_fixture',
        session: { id: 'sess_fixture', object: 'agent.session', status: 'active', spend_control: { limit: 50, consumed: 0 } } };
    const framing = (event, eol) => Buffer.from(`data: ${JSON.stringify(event)}${eol}${eol}`);
    const stream = chunks => new Response(new ReadableStream({ start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
    } }), { headers: { 'content-type': 'text/event-stream' } });
    const badEvent = Buffer.concat([Buffer.from('data: {"type":"note","text":"'), Buffer.from([0xc3, 0x28]),
        Buffer.from('"}\n\n')]);
    const folder = await mkdtemp(join(tmpdir(), 'legatus-stream-integrity-'));
    try {
        for (const [action, record, request, known, fields] of [
            ['responses.create', response, { model: 'fixture', input: 'Fixture', stream: true }, 'resourceId', {}],
            ['sessions.create', session, { agent: { model: 'fixture' }, spend_control: { limit: 50 }, stream: true }, 'sessionId', {}],
            ['sessions.events.stream', session, {}, 'sessionId', { id: 'sess_fixture' }],
        ]) {
            for (const [name, eol] of [['lf', '\n'], ['crlf', '\r\n'], ['cr', '\r']]) {
                const prior = framing(record, eol);
                const eventFile = join(folder, `${action}-${name}.jsonl`);
                const observed = await run(action, stream([Buffer.concat([prior, badEvent])]), { request, eventFile, ...fields });
                assert.equal(observed.calls, 1);
                assert.equal(observed.exit, 1);
                assert.equal(observed.result.localCode, 'invalid_stream_utf8');
                assert.equal(observed.result.receipt[known], record.response?.id ?? record.session.id);
                assert.equal(observed.result.savedEventPrefixCount, 1);
                const saved = (await readFile(eventFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
                assert.deepEqual(saved.map(row => row.event), [record]);
            }
        }
        const terminal = { type: 'agent.session.turn.completed', event_id: 'evt_completed', session_id: 'sess_fixture',
            turn_id: 'turn_fixture', subagent_id: null, turn: { id: 'turn_fixture', session_id: 'sess_fixture', status: 'completed' } };
        const started = { ...terminal, type: 'agent.session.turn.created', event_id: 'evt_started',
            turn: { ...terminal.turn, status: 'created' } };
        const literal = { ...session, session: { ...session.session, metadata: { note: 'ž �(' } } };
        const good = Buffer.concat([framing(literal, '\r\n'), framing(started, '\r\n'), framing(terminal, '\r\n')]);
        const request = { agent: { model: 'fixture' }, spend_control: { limit: 50 }, stream: true };
        const valid = await run('sessions.create', stream(Array.from(good, byte => Uint8Array.of(byte))), { request });
        assert.equal(valid.exit, 0);
        assert.equal(valid.result.receipt.sessionBudget.verification, 'matched');
        const fractional = good.toString().replace('"limit":50', '"limit":50.0000000000000001');
        const mismatch = await run('sessions.create', stream([Buffer.from(fractional)]), { request });
        assert.equal(mismatch.exit, 1);
        assert.equal(mismatch.result.receipt.sessionId, 'sess_fixture');
        assert.equal(mismatch.result.receipt.sessionBudget.verification, 'not-reported');
        const incomplete = await run('sessions.create', stream([Buffer.concat([framing(session, '\n'),
            Buffer.from('data: {"text":"'), Buffer.from([0xc3])])]), { request });
        assert.equal(incomplete.exit, 1);
        assert.equal(incomplete.result.localCode, 'invalid_stream_utf8');
        assert.equal(incomplete.result.receipt.sessionId, 'sess_fixture');
    } finally { await rm(folder, { recursive: true, force: true }); }
});

test('vector acknowledgements and conversation items distinguish absent evidence from wrong evidence', async () => {
    const vector = { object: 'vector_store', id: 'vs_fixture', status: 'completed',
        file_counts: { total: 0, completed: 0, failed: 0, cancelled: 0, in_progress: 0 } };
    const withFile = { request: { file_ids: ['file_fixture'] } };
    assert.equal((await run('vectorstores.create', vector)).exit, 0);
    const empty = await run('vectorstores.create', vector, withFile);
    assert.equal(empty.exit, 1);
    assert.equal(empty.result.receipt.vectorStoreVerification.reason, 'requested-files-not-accounted');
    assert.equal(empty.result.receipt.observedResourceStatus, 'completed');
    const pending = await run('vectorstores.create', { ...vector, status: 'in_progress' }, withFile);
    assert.equal(pending.exit, 0);
    assert.equal(pending.result.receipt.vectorStoreAttachmentVerification.state, 'pending');
    const counted = await run('vectorstores.create', { ...vector, file_counts: { ...vector.file_counts, total: 1, completed: 1 } }, withFile);
    assert.equal(counted.result.receipt.vectorStoreAttachmentVerification.state, 'identities-unverified');

    const conversation = { id: 'conv_fixture' };
    const message = content => ({ type: 'message', role: 'user', content: [content] });
    const page = data => ({ object: 'list', data, has_more: false });
    const input = { type: 'input_file', file_data: 'Zml4dHVyZQ==', filename: 'intended.txt' };
    for (const [filename, verdict] of [['intended.txt', 'verified'], [undefined, 'partial'], ['different.txt', 'mismatch']]) {
        for (const build of [message, part => ({ type: 'function_call_output', call_id: 'call_fixture', output: [part] })]) {
            const reply = page([{ ...build({ ...input, filename }), id: 'msg_fixture', status: 'completed' }]);
            const tested = await run('conversations.items.create', reply, { ...conversation, request: { items: [build(input)] } });
            assert.equal(tested.result.receipt.conversationItems.verification, verdict);
            assert.equal(tested.exit, verdict === 'verified' ? 0 : 1);
        }
    }
    const photo = { type: 'input_image', file_id: 'file_fixture' };
    const inputHigh = message({ ...photo, detail: 'high' });
    const both = page([{ ...inputHigh, id: 'msg_high', status: 'completed' },
        { ...message({ ...photo, detail: 'low' }), id: 'msg_low', status: 'completed' }]);
    const paired = await run('conversations.items.create', both, { ...conversation, request: { items: [message(photo), inputHigh] } });
    assert.equal(paired.result.receipt.conversationItems.verification, 'verified');
});

test('transcript annotations and provenance dates preserve valid empty or nullable data', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'legatus-result-evidence-'));
    try {
        const inputFile = join(folder, 'fixture.wav');
        const header = Buffer.from('52494646247d000057415645666d74201000000001000100803e0000007d00000200100064617461007d0000', 'hex');
        await writeFile(inputFile, Buffer.concat([header, Buffer.alloc(32000)]));
        const word = { word: 'Fixture', start: 0, end: 1 };
        const transcript = { text: 'Fixture', duration: 1, language: 'english' };
        const request = { model: 'whisper-1', response_format: 'verbose_json', timestamp_granularities: ['word'] };
        for (const [result, expected] of [[{ ...transcript, words: [word] }, 0], [{ ...transcript, text: '', words: [] }, 0],
            [{ ...transcript, words: [word, { ...word, word: ' ' }] }, 1]]) {
            const measured = await run('audio.transcriptions.create', result, { inputFile, request });
            assert.equal(measured.exit, expected);
            assert.deepEqual(measured.result.receipt.transcriptTimingVerification?.emptyText, expected ? ['word'] : undefined);
        }
        const outside = await run('audio.transcriptions.create', { ...transcript, duration: 100, words: [{ ...word, end: 99 }] },
            { inputFile, request });
        assert.equal(outside.exit, 1);
        assert.equal(outside.result.receipt.transcriptSourceAudio.seconds, 1);
        assert.equal(outside.result.receipt.transcriptTimingVerification.reason, 'input-duration-mismatch');
        assert.equal(outside.result.data.text, transcript.text);
        const diarized = await run('audio.transcriptions.create', { ...transcript, duration: 100, segments: [
            { type: 'transcript.text.segment', id: 'seg_one', speaker: 'A', text: transcript.text, start: 98, end: 99 },
        ] }, { inputFile, request: { model: 'gpt-4o-transcribe-diarize', response_format: 'diarized_json' } });
        assert.equal(diarized.exit, 1);
        assert.equal(diarized.result.receipt.transcriptTimingVerification.reason, 'input-duration-mismatch');
        for (const seconds of [1, 100]) {
            const plain = await run('audio.transcriptions.create', { text: transcript.text, usage: { type: 'duration', seconds } },
                { inputFile, request: { model: 'gpt-4o-transcribe', response_format: 'json' } });
            assert.equal(plain.exit, seconds === 1 ? 0 : 1);
            assert.equal(plain.result.receipt.transcriptDurationUsageVerification.state,
                seconds === 1 ? 'consistent-with-input' : 'unverified');
        }
        for (const [timestamp, expected] of [[null, 0], ['2024-02-29T01:20:00+01:00', 0], ['2026-02-30T01:20:00Z', 1], ['1900-02-29T01:20:00Z', 1]]) {
            const result = { object: 'content_provenance_check', created_at: 1, results: [
                { type: 'synthid', outcome: 'detected', model: null, generated_at: timestamp },
            ] };
            const measured = await run('provenance.create', result, { inputFile });
            assert.equal(measured.exit, expected);
            assert.equal(measured.result.receipt.provenanceVerification.state, expected ? 'unverified' : 'verified');
        }
    } finally { await rm(folder, { recursive: true, force: true }); }
});

test('incomplete Decisions requests never dispatch', async () => {
    const valid = { model: 'fixture', input: 'Fixture', questions: [{ type: 'predicate', instructions: 'Evaluate the fixture.' }] };
    for (const patch of [{ model: undefined }, { input: undefined }, { questions: [{ type: 'predicate' }] },
        { questions: [{ type: 'predicate', instructions: [null] }] },
        { questions: [{ type: 'score', instructions: 'Evaluate.' }] },
        { questions: [{ type: 'choice', instructions: 'Pick.' }] },
        { questions: [{ type: 'choice', instructions: 'Pick.', choices: [{ value: true }, { value: true }] }] },
        { questions: Array(401).fill(valid.questions[0]) }]) {
        const measured = await run('decisions.create', {}, { request: { ...valid, ...patch } });
        assert.equal(measured.calls, 0);
        assert.equal(measured.result.dispatch, 'not-attempted');
    }
});

test('vector store readiness checks the status and complete file counts in each response shape', async () => {
    const valid = { id: 'vs_fixture', object: 'vector_store', status: 'completed',
        file_counts: { in_progress: 0, completed: 1, failed: 1, cancelled: 0, total: 2 } };
    for (const action of ['vectorstores.create', 'vectorstores.retrieve', 'vectorstores.update', 'vectorstores.list']) {
        const listing = action.endsWith('.list');
        const options = listing || action.endsWith('.create') ? {} : { id: valid.id };
        for (const [status, counts, reason] of [
            ['completed', {}, undefined], ['in_progress', { in_progress: 1, total: 3 }, undefined],
            ['expired', {}, undefined], ['completed', { in_progress: 1, total: 3 }, 'completed-with-pending-files'],
            ['completed', { total: 0 }, 'file-count-total'], ['completed', { total: 3 }, 'file-count-total'],
            ['completed', { failed: undefined }, 'file-counts-unavailable'],
            ['completed', { failed: -1 }, 'file-count'],
        ]) {
            const store = { ...valid, status, file_counts: { ...valid.file_counts, ...counts } };
            const body = listing ? { object: 'list', data: [store], has_more: false } : store;
            const outcome = await run(action, body, options);
            const receipt = outcome.result.receipt;
            assert.equal(outcome.calls, 1, action);
            assert.equal(outcome.exit, reason ? 1 : 0, action);
            assert.equal(receipt.vectorStoreVerification.reason, reason, action);
            assert.deepEqual(outcome.result.data, JSON.parse(JSON.stringify(body)));
            if (!listing) {
                assert.equal(receipt.resourceId, valid.id);
                assert.equal(receipt.resourceStatus, reason ? undefined : status);
                assert.equal(receipt.observedResourceStatus, reason ? status : undefined);
            }
        }
    }
    for (const [action, row, id] of [
        ['files.list', { id: 'file_one', object: 'file', filename: 'fixture.txt', purpose: 'user_data', bytes: null, created_at: 1 }],
        ['vectorstores.list', valid],
        ['vectorstores.files.list', { id: 'file_one', object: 'vector_store.file', vector_store_id: valid.id }, valid.id],
    ]) {
        const page = { object: 'list', data: [row, { ...row, id: 'fixture_two' }], has_more: true };
        for (const limit of [1, 2]) {
            const outcome = await run(action, page, { id, request: { limit } });
            assert.equal(outcome.sent.url.searchParams.get('limit'), String(limit), action);
            assert.equal(outcome.exit, limit === 1 ? 1 : 0, action);
            assert.equal(outcome.result.receipt.pagination.nextPage, limit === 1 ? undefined : 'fixture_two');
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

test('conversation write binds explicit detail and namespace to the actual acknowledgement', async () => {
    const id = 'conv_fixture';
    const file = { type: 'input_file', file_id: 'file_fixture', detail: 'high' };
    const readback = async item => run('conversations.items.retrieve', item,
        { id: item.id, request: { conversation_id: id } });
    for (const [input, variant, missing] of [
        [{ role: 'user', content: [file] }, { detail: 'low' }, { detail: undefined }],
        [{ role: 'user', content: [{ ...file, type: 'input_image' }] }, { detail: 'low' }, { detail: undefined }],
        [{ type: 'function_call_output', call_id: 'call_fixture', output: [file] }, { detail: 'low' }, { detail: undefined }],
        [{ type: 'function_call', call_id: 'call_fixture', name: 'lookup', namespace: 'inventory', arguments: '{}' },
            { namespace: 'other' }, { namespace: undefined }],
    ]) {
        const field = input.content ? 'content' : input.output ? 'output' : undefined;
        for (const [patch, verdict] of [[{}, 'verified'], [variant, 'mismatch'], [missing, 'partial']]) {
            const stored = { type: 'message', status: 'completed', ...input, id: 'item_fixture',
                ...(field ? { [field]: [{ ...input[field][0], ...patch }] } : patch) };
            const observed = await run('conversations.items.create', { object: 'list', data: [stored], has_more: false },
                { id, request: { items: [input] } });
            assert.deepEqual(observed.sent.body.items, [input]);
            assert.equal(observed.result.receipt.conversationItems.verification, verdict);
            assert.equal(observed.exit, verdict === 'verified' ? 0 : 1);
            if (verdict === 'verified') {
                const retrieved = await readback(stored);
                assert.equal(retrieved.exit, 0);
                assert.deepEqual(retrieved.result.data, stored);
            }
        }
    }
});

test('Decisions preserves answers while marking incomplete distributions and inconsistent usage', async () => {
    const usage = { input_tokens: 10, output_tokens: 4, total_tokens: 14,
        input_tokens_details: { cached_tokens: 2, cache_write_tokens: 1 }, output_tokens_details: { reasoning_tokens: 1 } };
    const scores = [{ value: 0, label: 'low', probability: 0.75 }, { value: 1, label: 'high', probability: 0.25 }];
    const choices = [{ value: true, probability: 0.75 }, { value: 'true', probability: 0.25 }];
    const predicate = { name: null, type: 'predicate', probability: 0.25 };
    for (const [question, body] of [
        [{ name: 'check', type: 'score', levels: [{ label: 'low' }, { label: 'high' }] },
            { type: 'score', score: 0.25, probabilities: scores }],
        [{ name: 'check', type: 'choice', choices: [{ value: true }, { value: 'true' }] },
            { type: 'choice', choice: true, probabilities: choices }],
    ]) {
        const request = { model: 'fixture-alias', input: 'Fixture', questions: [
            { ...question, instructions: 'Evaluate the fixture.' }, { type: 'predicate', instructions: 'Is this a fixture?' },
        ] };
        const answer = { ...body, name: 'check', confidence: 0.75 };
        const correct = { model: 'fixture-resolved-model', usage, answers: [answer, predicate] };
        for (const [patch, decision, accounting, expected] of [
            [{}, undefined, undefined, 0],
            [{ answers: [{ ...answer, confidence: undefined }, predicate] }, 'answer-contract', undefined, 1],
            [{ answers: [{ ...answer, confidence: '0.75' }, predicate] }, 'answer-contract', undefined, 1],
            [{ answers: [{ ...answer, probabilities: undefined }, predicate] }, 'answer-contract', undefined, 1],
            [{ answers: [{ ...answer, probabilities: [] }, predicate] }, 'distribution-empty', undefined, 1],
            [{ answers: [predicate, answer] }, 'answer-contract', undefined, 1],
            [{ answers: [{ name: 'check', type: 'refusal' }, predicate] }, undefined, undefined, 0],
            [{ model: undefined }, undefined, 'model-missing', 1], [{ usage: undefined }, undefined, 'usage-missing', 1],
            [{ usage: { ...usage, total_tokens: 15 } }, undefined, 'token-total', 1],
            [{ usage: { ...usage, input_tokens_details: { cached_tokens: 11, cache_write_tokens: 0 } } },
                undefined, 'token-detail-count', 1],
            [{ usage: { ...usage, input_tokens_details: { cached_tokens: 10, cache_write_tokens: 1 } } },
                undefined, 'cache-read-write-total', 1],
            [{ usage: { ...usage, output_tokens_details: { reasoning_tokens: 5 } } },
                undefined, 'token-detail-count', 1],
        ]) {
            const result = { ...correct, ...patch };
            const observed = await run('decisions.create', result, { request });
            assert.deepEqual(observed.sent.body, request);
            assert.equal(observed.exit, expected);
            assert.equal(observed.result.receipt.decisionAnswerVerification?.reason, decision);
            assert.equal(observed.result.receipt.decisionUsageVerification?.reason, accounting);
            assert.deepEqual(observed.result.data, JSON.parse(JSON.stringify(result)));
        }
    }
});

test('input token counts require their own response type and an exact safe count', async () => {
    const request = { model: 'fixture', input: 'Fixture' };
    for (const [object, count, expected] of [
        ['response.input_tokens', 0, 0], ['response.input_tokens', 9007199254740991, 0],
        [undefined, 12, 1], ['response', 12, 1], ['response.input_tokens', -1, 1],
        ['response.input_tokens', 9007199254740992, 1],
    ]) {
        const outcome = await run('responses.inputtokens', { object, input_tokens: count }, { request });
        assert.equal(outcome.sent.url.pathname, '/v1/responses/input_tokens');
        assert.equal(outcome.exit, expected);
    }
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
    const file = { object: 'file', id: 'file-fixture', filename: 'original.txt', purpose: 'assistants', bytes: null, created_at: 1 };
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
        for (const [segments, expected] of [[[], 1], [[segment, { ...segment, id: 'seg_b', start: 0.5 }], 0],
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
        assert.equal((await run(action, { ...transcript, words: [] }, requestedWords)).exit, 1);
        assert.equal((await run(action, transcript, requestedSegments)).exit, 1);
        assert.equal((await run(action, { ...transcript, segments: [] }, requestedSegments)).exit, 1);
        const timed = { ...transcript, segments: [{ start: 0, end: 1, text: transcript.text, id: 0 }] };
        for (const [words, expected] of [[undefined, 0], [[{ start: 0, end: 1.0009, word: 'Fixture' }], 0],
            [[{ start: 0, end: 1.01, word: 'Fixture' }], 1]]) {
            const observed = await run(action, { ...timed, words }, verbose);
            assert.equal(observed.calls, 1);
            assert.equal(observed.exit, expected);
        }
        const both = { ...verbose, request: { ...verbose.request, timestamp_granularities: ['word', 'segment'] } };
        for (const [body, options, missing, sent] of [
            [{ ...timed, words: [{ start: 0, end: 1, word: 'Fixture' }] }, both, undefined, ['word', 'segment']],
            [{ ...timed, words: [] }, both, ['word'], ['word', 'segment']],
            [transcript, verbose, ['segment'], []],
            [{ ...transcript, text: '' }, verbose, undefined, []],
        ]) {
            const observed = await run(action, body, options);
            assert.deepEqual(observed.sent.timing, sent);
            assert.deepEqual(observed.result.receipt.transcriptTimingVerification?.missing, missing);
            assert.deepEqual(observed.result.data, body);
            assert.equal(observed.exit, missing ? 1 : 0);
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
        { request: { model: 'text-embedding-3-small', input: vectors.map(() => 'check'), ...request } });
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
    const base={model:'gpt-image-2.6-flare',prompt:'Example'};
    const partial = await run('images.generate', { data: [image] }, { request: { ...base,n: 2 } });
    assert.equal(partial.exit, 1);
    assert.deepEqual(partial.result.data.data, [image]);
    assert.equal(partial.result.receipt.imageOutput.completion, 'partial');
    assert.equal((await run('images.generate', { data: [{ b64_json: 'YR==' }] },{request:base})).exit, 1);
    assert.equal((await run('images.generate', { data: [{ b64_json: 'YWE\n' }] },{request:base})).exit, 1);
    assert.equal((await run('images.generate', { data: [{ url: 'https://example.com/artifact.png' }] },
        { request: { ...base,response_format: 'url' } })).exit, 0);
    const explicit = { request: { ...base,output_format: 'svg' } };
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
    const compaction = { type: 'compaction', id: 'cmp_fixture', encrypted_content: 'opaque-fixture' };
    const base = { id: 'resp_fixture', object: 'response', status: 'completed', output: [call], usage };
    const cases = [
        [base],
        [{ ...base, output: [custom] }],
        [{ ...base, output: [{ ...custom, input: '' }] }],
        [{ ...base, output: [compaction] }],
        [{ ...base, output: [{ ...compaction, id: undefined }] }, 'responseOutputVerification', 'output-compaction-id'],
        [{ ...base, output: [{ ...compaction, id: 42 }] }, 'responseOutputVerification', 'output-compaction-id'],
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
        output: [compaction] };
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
    for (const id of [undefined, 12, ' ']) {
        const output = [{ ...compact.output[0], id }];
        const result = await run('responses.compact', { ...compact, output, usage }, { request });
        assert.equal(result.exit, 1);
        assert.equal(result.result.receipt.responseOutputVerification.reason, 'output-compaction-id');
    }
    const reused = await run('responses.create', base, { request: { ...request,
        input: [{ type: 'compaction', encrypted_content: compact.output[0].encrypted_content }] } });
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

test('acknowledgements and partial representations cannot certify a read or create a download', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'legatus-http-status-'));
    const result = { id: 'resp_fixture', object: 'response', status: 'completed', output: [] };
    try {
        for (const status of [200, 202, 206]) {
            const response = await run('responses.retrieve', Response.json(result, {status}), {id: result.id});
            assert.equal(response.exit, status === 200 ? 0 : 1);
            const outputFile = join(folder, 'download-' + status);
            const file = await run('files.content', new Response('fixture', {status}), {id: 'file-fixture',outputFile});
            assert.equal(file.exit, status === 200 ? 0 : 1);
            if (status === 200) assert.equal(await readFile(outputFile,'utf8'),'fixture');
            else await assert.rejects(readFile(outputFile),{code:'ENOENT'});
        }
    } finally { await rm(folder,{recursive:true,force:true}); }
});
