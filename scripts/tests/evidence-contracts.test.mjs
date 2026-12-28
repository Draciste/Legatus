import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { verifyWave } from '../openai-wave.mjs';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildClient, runInvocation, operationCatalog } from '../openai-agents.mjs';
import { planBatchRecovery, verifyBatchArtifacts } from '../openai-batch-recovery.mjs';
import { fundingReview } from '../openai-funding.mjs';
import { discover, estimateWork } from '../openai-workbench.mjs';
import { describeFileInputs } from '../openai-file-coverage.mjs';
import { announcement } from '../update/cli.mjs';
import { applyHostInventory, hostFreshness } from '../update/inventory.mjs';

const sdk = fileURLToPath(new URL('../agents-sdk/', import.meta.url));
const message = { type: 'message', id: 'msg_a', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '日本' }] };
const completed = { object: 'response', status: 'completed', model: 'gpt-4.1-mini', store: false, id: 'resp_a', output: [message] };
const request = { input: 'ověř', model: completed.model };
async function send(action, options, reply) {
    const calls = [], events = [];
    const client = await buildClient('fixture', sdk, async (url, init) => {
        calls.push({ path: new URL(url).pathname, body: init.body });
        // A successful receiving transport consumes the multipart stream.
        if (init.body && typeof init.body !== 'string') await new Request(url, { ...init, duplex: 'half' }).arrayBuffer();
        return reply instanceof Response ? reply : Response.json(reply);
    }, 'admin-fixture');
    const old = process.exitCode;
    try {
        process.exitCode = 0;
        await runInvocation(client, { action, ...options }, event => events.push(structuredClone(event)));
        return { calls, events, last: events.at(-1), exit: process.exitCode };
    } finally { process.exitCode = old; }
}
async function scratch(t) {
    const root = await mkdtemp(join(tmpdir(), 'legatus-evidence-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    return root;
}

test('model list and detail share a single safe segment without widening resource IDs', async () => {
    const data = ['gpt-4.1-mini', 'gpt-5.5', 'ft:gpt-4.1:org::id', 'gpt-4o'].map(id => ({ id, object: 'model' }));
    const listed = await send('models.list', {}, { object: 'list', data });
    assert.equal(listed.exit, 0);
    for (const model of listed.last.data.data) {
        const read = await send('models.retrieve', { id: model.id }, model);
        assert.equal(read.exit, 0);
        assert.equal(read.last.receipt.resourceId,model.id);
        assert.equal(read.last.receipt.modelLifecycle.model,model.id);
        const segment = read.calls[0].path.split('/').at(-1);
        assert.equal(decodeURIComponent(segment), model.id);
    }
    for (const id of ['.', '..', 'dev/a', 'a\\b', 'a\n', ' ', 'a%2fb', '?a', '#part', '☃']) {
        assert.equal((await send('models.retrieve', { id }, {})).calls.length, 0);
    }
    assert.equal((await send('files.retrieve', { id: 'file-name.1' }, {})).calls.length, 0);
    for (const items of [[...data, data[0]], [{ object: 'model', id: ' ' }]]) {
        assert.equal((await send('models.list', {}, { object: 'list', data: items })).exit, 1);
    }
    for (const error of [null, { code: 'server_error' }]) {
        assert.equal((await send('models.list', {}, { object: 'list', data: [], error })).exit, error ? 1 : 0);
    }
});

test('completed contradictions retain identity and cannot feed the next consumer over JSON or SSE', async () => {
    const effects = [], checked = [];
    for (const stream of [false, true]) {
        for (const [label, patch] of Object.entries({
            ok: { error: null, incomplete_details: null }, failure: { error: { code: 'server_error' } },
            stopped: { incomplete_details: { reason: 'max_output_tokens' } },
            mixed: { output: [{ ...message, content: [...message.content, { type: 'input_text', text: 'bad' }] }] },
            novel: { output: [{ type: 'future_output' }] },
        })) {
            const response = { ...completed, ...patch };
            const created = { type: 'response.created', sequence_number: 0,
                response: { ...completed, status: 'in_progress', output: [] } };
            const event = { type: 'response.completed', sequence_number: 1, response };
            const reply = stream ? new Response([created, event].map(item =>
                'event: ' + item.type + '\ndata: ' + JSON.stringify(item) + '\n\n').join(''),
                { headers: { 'content-type': 'text/event-stream' } }) : response;
            const result = await send('responses.create', { request: { ...request, stream } }, reply);
            const { receipt } = result.last;
            assert.equal(receipt.resourceId, response.id, label);
            assert.equal(result.exit, label === 'ok' ? 0 : 1, label);
            checked.push([stream, label]);
            if (receipt.nextStep === 'inspect-output' && receipt.responseOutputKinds?.includes('text')) {
                effects.push([stream, label, response.output[0].content[0].text]);
            }
        }
    }
    assert.deepEqual(checked, [false,true].flatMap(stream =>
        ['ok','failure','stopped','mixed','novel'].map(label => [stream,label])));
    assert.deepEqual(effects, [[false, 'ok', '日本'], [true, 'ok', '日本']]);
});

test('Batch binds response identities across rows in both wait and recovery', async t => {
    const root = await scratch(t);
    const batch = { object: 'batch', id: 'batch_run', input_file_id: 'file_in', output_file_id: 'file_out',
        endpoint: '/v1/responses', status: 'completed', request_counts: { total: 2, completed: 2, failed: 0 } };
    async function artifact(fileId, rows) {
        const path = join(root, fileId + '.jsonl');
        const text = rows.map(o => JSON.stringify(o)).join('\n') + '\n';
        await writeFile(path, text);
        return { path, fileId, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') };
    }
    const ids = ['one', 'two'];
    const input = await artifact('file_in', ids.map(custom_id =>
        ({ custom_id, url: batch.endpoint, method: 'POST', body: { ...request, input: custom_id } })));
    for (const same of [true, false]) {
        const output = { type: 'output', ...await artifact('file_out', ids.map(custom_id =>
            ({ custom_id, id: 'line', response: { status_code: 200, request_id: 'req', body: { ...completed,
                id: same ? 'resp_same' : 'resp_' + custom_id } } }))) };
        const check = await verifyBatchArtifacts(batch, [output], undefined, input);
        assert.equal(check.state, 'input-ids-verified');
        assert.equal(check.observed.verifiedResponseOutputs, same ? 0 : 2);
        assert.equal(check.binding.conflictingResponseRows, same ? 2 : 0);
        assert.equal(check.binding.usage['not-reported'], 2);
        assert.deepEqual(check.binding.warnings.map(entry => entry.kind), ['line', 'request']);
        const plan = await planBatchRecovery({ wait: { receipt: { action: 'batches.wait', requestedId: batch.id },
            data: { batch, files: [output] } }, input: { receipt: { action: 'files.content', requestedId: 'file_in' }, data: input } });
        assert.equal(plan.tally.reviewOutput, same ? 2 : 0);
        assert.equal(plan.canPublish, false);
    }
    const mixed = { type: 'output', ...await artifact('file_out', ids.map((custom_id, i) =>
        ({ custom_id, response: { status_code: 200, body: { ...completed, id: 'resp_' + custom_id,
            model: i ? 'other' : completed.model,
            usage: { input_tokens: 3, output_tokens: 1, total_tokens: i ? 1 : 4 } } } }))) };
    const check = await verifyBatchArtifacts(batch, [mixed], undefined, input);
    assert.deepEqual(check.binding.usage, { consistent: 1, invalid: 1 });
    assert.equal(check.binding.parameters['model-different-identifier'], 1);
    assert.equal(check.observed.verifiedResponseOutputs, 1);
});

test('session acknowledgements do not certify budget or authorise the next turn', async () => {
    for (const [status, consumed, step, state] of [['idle', 0, 'ready', 'reported'], ['idle', 51, 'review', 'over-limit'],
        ['idle', -1, 'review', 'invalid'], ['budget_reached', 50, 'blocked', 'reported'], ['failed', null, 'blocked', 'not-reported']]) {
        const { last, exit } = await send('sessions.create', { request: { spend_control: { limit: 50 } } },
            { object: 'agent.session', id: 'sess_a', status, spend_control: { limit: 50, consumed } });
        assert.equal(exit, 0);
        assert.equal(last.receipt.sessionBudget.verification, 'matched');
        assert.equal(last.receipt.sessionBudget.consumptionState, state);
        assert.equal(last.receipt.nextStep, step);
    }
});

test('forecast floors survive malformed modes and switches and unrelated rate evidence', () => {
    const scope = { organization: 'org', project: 'p' };
    const plan = (mode, extra, source = {}) => estimateWork({ model: 'fixture', mode, scope,
        forecast: { inputTokens: 110, outputTokens: 20, tpm: 1, ...extra },
        capacity: { model: 'fixture', mode, ...scope, checkedAt: new Date(Date.now() - 5000).toISOString(),
            validUntil: new Date(Date.now() + 60000).toISOString(), tpm: 100, tpmUsed: 0, source: 'fixture', ...source } });
    for (const mode of ['standard', 'STANDARD', 'standardd', 'flex', 'future']) {
        for (const multiStep of [undefined, 'true', 'false', 0, 1, {}, [], null, false]) {
            assert.notEqual(plan(mode, { multiStep }).checks[0].fitsEstimate, true);
        }
    }
    assert.equal(plan('standard', {}).checks[0].need, 130);
    assert.equal(plan('standard', { sameMinuteAdditionalInputTokens: 45 }).checks[0].need, 175);
    for (const [sourceAction, sourceMethod] of [['files.delete','DELETE'], ['batches.cancel','POST'], ['models.list','GET']]) {
        const source = { sourceAction, sourceMethod };
        assert.equal(plan('standard', {}, source).checks[0].fitsEstimate, null);
        assert.equal(plan('standard', {}, { ...source, scopeConfirmed: true }).checks[0].fitsEstimate, false);
    }
    assert.equal(plan('standard', {}, { sourceAction: 'responses.create', sourceMethod: 'POST' }).checks[0].fitsEstimate, false);
});

test('negative funding observations cannot certify a positive balance or veto another source', () => {
    const now = Date.parse('2026-03-29T01:00:00Z');
    const row = { kind: 'platform-grant', unit: 'USD', available: true, remaining: 200, scopeId: 'org', source: 'fixture',
        checkedAt: '2026-03-29T01:59:59+01:00', validUntil: '2026-03-29T03:01:00+02:00' };
    for (const outcome of ['permission_denied', 'insufficient_quota', 'billing_hard_limit_reached', 'credits_exhausted']) {
        const { observations } = fundingReview({ scope: { organization: 'org' }, workload: 'platform', unit: 'USD',
            estimatedAmount: 150, observations: [{ ...row, grantId:'A', outcome }, {...row,grantId:'B'}] }, now);
        const unknown = fundingReview({ scope:{organization:'org'}, workload:'platform', unit:'USD',
            estimatedAmount:150, observations:[{...row,outcome},row] },now);
        assert.equal(unknown.observations[1].estimateFits,null);
        assert.equal(observations[0].availability, 'conflicting');
        assert.equal(observations[0].estimateFits, null);
        assert.equal(observations[1].estimateFits, true);
    }
});

test('host inventory distinguishes calendar validity, recency and exact installed component names', () => {
    const now = Date.parse('2024-02-29T12:00:00Z');
    for (const stamp of ['2023-02-29T12:00:00Z', '2024-04-31T12:00:00Z', '2024-02-29T12:00:00', '2024-03-01T00:00:00Z']) {
        assert.equal(hostFreshness(stamp, now), 'invalid');
    }
    assert.equal(hostFreshness('2024-02-29T13:00:00+01:00', now), 'fresh');
    const name = 'OpenAI Plugin Eval', rows = [{ name }];
    const snapshot = { observedAt: new Date().toISOString(), components: [{ name, present: true, installed: '1.2.3', latest: '1.2.4' }] };
    applyHostInventory(rows, snapshot, 'local');
    assert.match(announcement({ dependencies: rows }), /1\.2\.4/);
    rows[0].host.observedAt = '1999-01-01T00:00:00Z';
    assert.doesNotMatch(announcement({ dependencies: rows }) ?? '', /1\.2\.4/);
    assert.throws(() => applyHostInventory(rows, { ...snapshot, components: [{ name: 'Plugin Eval', present: true }] }, 'local'),
        /Unsupported inventory name/);
});

test('catalogued minimum fields reject omissions locally and canonical discovery survives aliases', async t => {
    const dir = await scratch(t);
    const catalog = operationCatalog();
    const version = JSON.parse(await readFile(join(sdk, 'package.json'), 'utf8')).dependencies.openai;
    await writeFile(join(dir, 'x.wav'), 'fixture');
    for (const [action, meta] of Object.entries(catalog)) {
        assert.equal(discover(action).matches[0]?.action, action);
        if (!meta.bodyRequired) continue;
        assert.match(meta.schemaSource, /^openai@\d+\.\d+\.\d+$/);
        assert.match(version, /^\d+\.\d+\.\d+$/);
        for (const field of meta.bodyRequired) {
            assert(meta.required.includes(field));
            const input = { ...meta.exampleRequest };
            delete input[field];
            const attempt = await send(action, { request: input, ...(meta.inputFile ? { inputFile: join(dir, 'x.wav') } : {}),
                ...(meta.outputFile ? { outputFile: join(dir, 'output.bin') } : {}) }, {});
            assert.equal(attempt.calls.length, 0, action + '.' + field);
            assert.equal(attempt.exit, 1);
        }
    }
    const aliases = { 'image generation': 'images.generate', 'obrázek': 'images.generate', 'převod textu na řeč': 'realtime.speech',
        'transcribe audio': 'audio.transcriptions.create', 'job recovery': 'jobs', 'job status': 'jobs',
        'obnovit úlohu': 'jobs', 'obnov výsledek': 'jobs', 'delayed processing': 'estimate' };
    for (const [query, action] of Object.entries(aliases)) assert.equal(discover(query).matches[0]?.action, action, query);
    for (const query of ['do not generate images', 'nespouštěj obrázek', 'obnov výsledek']) {
        assert(!discover(query).matches.some(m => m.startsRemoteWork || m.mutatesRemoteState), query);
    }
});

test('stable instructions are not duplicated by either request builder and encoded file cues stay local', async () => {
    const part = { type: 'input_text', text: '日本' };
    for (const content of ['日本', [part], [part, part], [{ ...part, extra: true }]]) {
        for (const action of ['responses.create', 'responses.inputtokens']) {
            const count = action === 'responses.inputtokens';
            const result = await send(action, { stableInstructions: '日本', ...(count ? { countFromResponse: true } : {}),
                request: { model: completed.model, input: [{ role: 'developer', content }, { role: 'user', content: 'hello' }] } },
                count ? { object: 'response.input_tokens', input_tokens: 8 } : completed);
            assert.equal(result.exit, 0);
            const sent = JSON.parse(result.calls[0].body).input;
            assert.equal(sent.length, typeof content === 'string' || content.length === 1 && !content[0].extra ? 2 : 3);
            assert.deepEqual(sent.at(-2).content, content);
        }
    }
    for (const [suffix, pdf] of [['a.pdf', true], ['a%2Epdf?q=q', true], ['a%252epdf', false], ['a%2fb.pdf', false], ['%zz.pdf', false]]) {
        const file = { type: 'input_file', file_url: 'https://example.test/' + suffix };
        assert.equal(describeFileInputs([file]).formats[0].mode, pdf ? 'pdf-visual-and-text' : 'unknown');
        assert.equal(file.file_url, 'https://example.test/' + suffix);
    }
});

test('image size conflicts retain canvas evidence without publishing the wrong bytes', async t => {
    const dir = await scratch(t);
    const b64_json = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mOsMAoIYGBgYGBigAIAFF4BTnydIREAAAAASUVORK5CYII=';
    for (const size of ['1024x1024', 'auto', '2x2']) {
        const outputFile = join(dir, size + '.png');
        const result = await send('images.generate', { request: { model:'gpt-image-2.6-flare', prompt: 'example', size, output_format: 'png' }, outputFile },
            { created: 1, data: [{ b64_json }] });
        const mismatch = size === '1024x1024';
        assert.equal(result.exit, mismatch ? 1 : 0);
        const info = result.last.receipt.imageOutput.sizes[0];
        assert.equal(info.observedSize, '2x2');
        if (mismatch) {
            assert.equal(info.state, 'mismatch');
            await assert.rejects(readFile(outputFile), { code: 'ENOENT' });
        } else assert.deepEqual(await readFile(outputFile), Buffer.from(b64_json, 'base64'));
    }
});

test('WAV structure and transcript agreement remain independent of successful decoding', async t => {
    const path = join(await scratch(t), 'řeč.wav');
    const wav = Buffer.alloc(244);
    wav.write('RIFF');
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(24000, 24);
    wav.writeUInt32LE(48000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(wav.length - 44, 40);
    for (const [encoding, codec] of [[999, 'unassessed'], [1, 'pcm']]) {
        wav.writeUInt16LE(encoding, 20);
        await writeFile(path, wav);
        const file = await open(path);
        try {
            const meta = await verifyWave(file, wav.length);
            assert.equal(meta.codec, codec);
            assert.equal(meta.decoded, false);
        } finally { await file.close(); }
    }
    const segment = { id: 0, seek: 0, start: 0, end: 0.004, text: 'Příliš', tokens: [1],
        temperature: 0, avg_logprob: -0.2, compression_ratio: 0.8, no_speech_prob: 0.01 };
    for (const [text, state] of [['PŘÍLIŠ!'.normalize('NFD'), 'normalized-match'], ['Málo', 'review']]) {
        const { exit, last } = await send('audio.transcriptions.create', { inputFile: path, request: {
            model: 'whisper-1', response_format: 'verbose_json', timestamp_granularities: ['segment'] } },
            { task: 'transcribe', language: 'czech', duration: 0.004167, text, segments: [segment] });
        assert.equal(exit, 0);
        assert.equal(last.receipt.transcriptSourceAudio?.state, 'measured');
        assert.deepEqual(last.receipt.transcriptTextComparison, { state, exact:false, advisoryOnly: true });
    }
});

test('missing cost evidence and unconfirmed requested access do not imply readiness', async () => {
    const reply = await send('admin.usage.costs', { request: { start_time: 1 } }, { object: 'page', has_more: false,
        data: [{ object: 'bucket', start_time: 1, end_time: 86401, results: [{ object: 'organization.costs.result', amount: {} }] }] });
    assert.equal(reply.last.receipt.adminMetricVerification?.state, 'unverified');
    const create = await send('responses.create', { request: { ...request, access_programs: { cyber: 'daybreak_blue' } } },
        { ...completed, access_programs: { cyber: 'standard' } });
    assert.equal(create.last.receipt.nextStep, 'review');
    assert.equal(create.last.receipt.resourceId, completed.id);
    assert.equal(create.last.receipt.daybreak.configurationState, 'mismatch');
});

test('model identity and tool outcomes survive the JSON and streaming paths', async () => {
    const model = 'ft:gpt-4.1:org::id';
    for (const stream of [false,true]) {
        const invoke = async (requested, reported, items = []) => {
            const response = {...completed,model:reported,output:[message,...items]};
            const events = [{type:'response.created',sequence_number:0,
                response:{...response,status:'in_progress',output:[]}},
                {type:'response.completed',sequence_number:1,response}];
            const reply = stream ? new Response(events.map(event =>
                'event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n').join(''),
                {headers:{'content-type':'text/event-stream'}}) : response;
            const result = await send('responses.create',{request:{...request,model:requested,stream}},reply);
            assert.equal(result.exit,0);
            return result.last.receipt;
        };
        for (const requested of [model,'m'.repeat(121),'m'.repeat(256)]) {
            for (const [reported,state] of [[requested,'exact'],['other','different-identifier'],
                [null,'not-reported'],['bad value','invalid-report']]) {
                const r = await invoke(requested,reported);
                assert.equal(r.modelIdentity.requested, requested);
                assert.equal(r.modelIdentity.state,state);
                assert.equal(r.nextStep,state==='exact'?'inspect-output':'review');
            }
        }
        for (const [item,kind] of [
            [{type:'mcp_approval_request',id:'mcpr_a'},'approval-required'],
            [{type:'mcp_call',error:'failure'},'tool-failed'],
            [{type:'image_generation_call',status:'failed'},'tool-failed'],
            [{type:'code_interpreter_call',status:'in_progress'},'tool-pending'],
            [{type:'web_search_call'},'tool-unverified'],
            [{type:'mcp_call',id:'mcp_a',status:'completed',output:'ok'},'tool-unverified'],
            [{type:'mcp_call',id:'mcp_a',name:'test',server_label:'local',arguments:'{}',status:'completed',output:'ok'},'structured'],
        ]) {
            const r = await invoke(model,model,[item]);
            assert.deepEqual(r.responseOutputKinds,['text',kind]);
            assert.equal(r.nextStep,kind==='structured'?'inspect-output':'review');
        }
    }
});

test('file and model metadata agree across routes and over-limit pages retain a parent conflict', async () => {
    const file = {object:'file',id:'file_a',created_at:80,filename:'a.txt',bytes:4,purpose:'user_data'};
    const model = {object:'model',id:'fixture',created:123,owned_by:'fixture'};
    for (const [kind,item,changes] of [
        ['files',file,[{status:'completed'},{bytes:true},{status_details:{}},{expires_at:79}]],
        ['models',model,[{created:false},{created:-1},{owned_by:' '},{owned_by:3}]]
    ]) {
        for (const fields of [null,...changes]) {
            const row = {...item,...fields};
            const list = await send(kind+'.list',{}, {object:'list',has_more:false,data:[row]});
            const detail = await send(kind+'.retrieve',{id:item.id},row);
            for (const result of [list,detail]) {
                assert.equal(result.calls.length,1);
                assert.equal(result.exit,fields ? 1 : 0,kind+' '+JSON.stringify(fields));
            }
        }
    }
    const a = {object:'skill.version',id:'a',skill_id:'skill_A'};
    for(const skill_id of [a.skill_id,'other']) {
        const res = await send('skills.versions.list',{id:a.skill_id,request:{limit:1}},
            {object:'list',has_more:false,data:[a,{...a,id:'b',skill_id}]});
        assert.equal(res.exit,1);
        assert.equal(res.last.receipt.pagination.reason,'page-limit');
        assert.deepEqual(res.last.receipt.pagination.also ?? [],skill_id===a.skill_id?[]:['parent-mismatch']);
    }
});
