import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rename, mkdir, rm, rmdir, unlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { benchmark, discover, estimateWork, validateAudit } from '../openai-workbench.mjs';
import { parseBatchJson, planBatchRecovery, verifyBatchArtifacts } from '../openai-batch-recovery.mjs';
import { buildClient, operationCatalog, runInvocation, runWorkspace } from '../openai-agents.mjs';
import { runResponsesPilot } from '../openai-responses-pilot.mjs';

const finding = id => ({ id, title: 'Test finding', evidence: ['fixture:1'], status: 'observed', uncertainty: '' });

async function fixture(work) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'openai-workbench-'));
    try {
        return await work(dir);
    } finally {
        await rm(dir, {recursive:true, force:true, maxRetries:3});
    }
}

const mcpEntry = fileURLToPath(new URL('../openai-workbench-mcp.mjs', import.meta.url));
const mcpTestEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(OPENAI_|CODEX_API_KEY$|NODE_|LEGATUS_MCP_)/i.test(name)));

function mcpReplies(dir, requests, { isolatedPath = false, powerShell = '', envelopes = false, initialization = {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fixture', version: '1' },
} } = {}) {
    const messages = [
        ['initialize', initialization],
        ...requests,
    ].map((request, id) => JSON.stringify(Array.isArray(request) && typeof request[0] === 'string'
        ? { jsonrpc: '2.0', id, method: request[0], params: request[1] } : request)).join('\n') + '\n';
    const argv = [mcpEntry, dir, dir, powerShell];
    let env = mcpTestEnv;
    if (isolatedPath) {
        env = Object.fromEntries(Object.entries(env).filter(([name]) => !/^PATH$/i.test(name)));
        env.PATH = dir;
        if (process.platform === 'win32') {
            // Windows restores ProgramFiles when a new process starts.
            argv.unshift('--input-type=module', '-e', "import { pathToFileURL } from 'node:url'; " +
                'process.env.ProgramFiles = process.argv[2]; await import(pathToFileURL(process.argv[1]).href);');
        }
    }
    const result = spawnSync(process.execPath, argv,
        { input: messages, encoding: 'utf8', timeout: 45_000, env });
    requireProcess(result, 'MCP tool process');
    return result.stdout.trim().split('\n').map(line => {
        const message = JSON.parse(line);
        if (envelopes) return message;
        assert.ok(message?.jsonrpc === '2.0' && message.result && !message.error, JSON.stringify(message?.error));
        return message.result;
    });
}

import { integrationSkip, requireJobPage, requireProcess, collectJobRows } from '../test-qualification.mjs';
const pwshTest = { skip: integrationSkip() };
function inventoryJobs(dir, args, first) {
    return collectJobRows(cursor => {
        if (cursor === undefined && first !== undefined) return first;
        const [, result] = mcpReplies(dir, [['tools/call', {name:'list_jobs',
            arguments:{...args,...(cursor===undefined?{}:{cursor})}}]]);
        return result;
    }, args.limit);
}
test('MCP inventories real checkpoints with legacy names and ignores unrelated files', {skip:pwshTest.skip}, () => fixture(async dir => {
    const client = { responses: { create: () => ({ asResponse: async () => Response.json({ object: 'response',
        id: 'resp_fixture', status: 'completed', store: false, output: [] }) }) } };
    const receipt = path.join(dir, 'obnova 日本 bez přípony');
    await runInvocation(client, { action: 'responses.create', request: { model: 'gpt-4o-mini', input: 'audit' },
        checkpointPath: receipt }, () => {});
    await writeFile(path.join(dir, 'unrelated.txt'), 'unrelated file\n');
    assert.deepEqual(inventoryJobs(dir,{limit:30}).map(row => path.basename(row.checkpoint)), [path.basename(receipt)]);
}));

test('checkpoint pages preserve corrupted legacy evidence and can advance past foreign logs', {skip:pwshTest.skip}, () => fixture(async dir => {
    const write = (name, value) => writeFile(path.join(dir, name), value);
    const witness = JSON.stringify({ action: 'responses.create', phase: 'result', clientRequestId: 'legacy',
        resourceId: 'resp_fixture', resourceStatus: 'completed', outcome: 'response.completed',
        responseOutputVerification: { state: 'unverified', reason: 'output-item' } }) + '\n';
    await write('a-log.txt', '{"unrelated":"日本"}\n'.repeat(5000));
    await write('broken 日本', witness + 'malformed\n');
    await write('broken-encoding', Buffer.concat([Buffer.from(witness), Buffer.from([255, 10])]));
    await write('legacy-good', witness.replace('"action"', '"\\u0061ction"'));
    await write('only-tail', '{"unfinished"');
    const now = new Date();
    for (const name of await readdir(dir)) await utimes(path.join(dir, name), now, now);
    const jobsEntry = fileURLToPath(new URL('../openai-jobs.ps1', import.meta.url));
    let cursor = '';
    const seenCursors = new Set();
    const jobs = [];
    for (let pageIndex = 0; pageIndex < 7; pageIndex++) {
        const command = '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ' +
            '& $env:FIXTURE_JOBS -Directory $env:FIXTURE_DIR -Cursor $env:FIXTURE_CURSOR -Limit 1 -ScanCandidates 1 -Page -WithNext';
        const page = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command],
            { timeout: 30000, encoding: 'utf8', windowsHide: true, env: { ...mcpTestEnv,
                FIXTURE_DIR: dir, FIXTURE_JOBS: jobsEntry, FIXTURE_CURSOR: cursor } });
        requireProcess(page,'PowerShell checkpoint page ' + pageIndex);
        const result = JSON.parse(page.stdout);
        if (pageIndex === 0) {
            assert.deepEqual(result.jobs, []);
            assert.equal(result.scan.state, 'budget-limited');
        }
        jobs.push(...result.jobs);
        if (!result.hasMore) { cursor = ''; break; }
        assert.ok(result.nextCursor && !seenCursors.has(result.nextCursor),'PowerShell checkpoint page repeated cursor');
        seenCursors.add(result.nextCursor);
        cursor = result.nextCursor;
    }
    assert.equal(cursor, '');
    assert.deepEqual(jobs.map(job => [path.basename(job.checkpoint), job.state, job.next.category]), [
        ['broken 日本', 'invalid_checkpoint_lines', 'reconcile'],
        ['broken-encoding', 'invalid_checkpoint_lines', 'reconcile'],
        ['legacy-good', 'recorded', 'review_response'],
    ]);
    assert.equal(jobs.at(-1).outcome, 'response-output-unverified');
    assert.equal(jobs.at(-1).observedResponseOutcome, 'response.completed');
}));

test('result inventory is read-only, scoped, searchable and truthfully paginated', () => fixture(async dir => {
    const data = ['case 日本-01.md', 'case 日本-02.txt', 'other.json', '.hidden.md'];
    for (const name of data) await writeFile(path.join(dir, name), 'body requires explicit read');
    function list(args) {
        const [, result] = mcpReplies(dir, [['tools/call', { name: 'list_results', arguments: args }]]);
        assert.equal(result.isError, undefined, JSON.stringify(result.structuredContent));
        return JSON.parse(result.content[0].text);
    }
    const first = list({ contains: '日本', limit: 1 });
    assert.deepEqual(first.items.map(item => item.name), [data[0]]);
    assert.equal(first.hasMore, true);
    assert.equal(first.complete, true);
    assert.equal(first.items[0].text, undefined);
    const cutoff = first.items[0].modifiedAt;
    assert.match(cutoff, /\.\d{9}Z$/);
    assert.deepEqual(list({ name: data[0], modifiedAfter: cutoff }).items, []);
    assert.deepEqual(list({ name: data[0], modifiedAfter: cutoff, modifiedAfterName: data[0] }).items, []);
    assert.equal(list({ name: data[0], modifiedAfter: cutoff, modifiedAfterName: 'a.txt' }).items.length, 1);
    const second = list({ contains: '日本', limit: 1, after: first.nextAfter });
    assert.deepEqual(second.items.map(item => item.name), [data[1]]);
    assert.equal(second.hasMore, false);
    assert.deepEqual(list({ modifiedAfter: '2099-01-01T04:05:06+01:00' }).items, []);
    assert.deepEqual(list({}).items.map(item => item.name), data.slice(0, 3));
    assert.deepEqual(list({ name: data[1] }).items.map(item => item.name), [data[1]]);
    assert.deepEqual(list({ name: 'absent.txt' }).items, []);
}));

test('result scan cursors advance even over empty pages and reject a changed source', { timeout: 60000 }, () => fixture(async dir => {
    const target = 'tail_日本_🚀.txt';
    const foreign = Array.from({ length: 5001 }, (_, index) => path.join(dir, `foreign-${index}`));
    for (let offset = 0; offset < foreign.length; offset += 256) {
        await Promise.all(foreign.slice(offset, offset + 256).map(name => writeFile(name, '')));
    }
    await writeFile(path.join(dir, target), 'result');
    const mcp = spawn(process.execPath, [mcpEntry, dir, dir], { env: mcpTestEnv, stdio: ['pipe','pipe','inherit'] });
    const finish = once(mcp, 'close');
    const reader = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
    let id = 0;
    async function request(method, params) {
        mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
        const reply = JSON.parse((await reader.next()).value);
        assert.equal(reply.id, id);
        return reply.result;
    }
    const list = async (args,expectedError) => {
        const reply=await request('tools/call', { name: 'list_results', arguments: args });
        assert.equal(reply.isError,expectedError ? true : undefined,JSON.stringify(reply.structuredContent));
        assert.equal(reply.structuredContent?.code,expectedError);
        return JSON.parse(reply.content[0].text);
    };
    try {
        await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
        const first = await list({ contains: target });
        assert.equal(first.complete, false);
        assert.equal(first.nextAfter, null);
        assert.ok(first.nextCursor);
        let next = first;
        const names = first.items.map(item => item.name);
        for (let step = 0; next.nextCursor && step < 12; step++) {
            next = await list({ cursor: next.nextCursor });
            names.push(...next.items.map(item => item.name));
        }
        assert.equal(next.complete, true);
        assert.deepEqual(names, [target]);
        assert.equal((await list({ cursor: first.nextCursor },'result_cursor_expired')).code, 'result_cursor_expired');
        const stale = await list({ contains: 'absent' });
        await writeFile(path.join(dir, 'new-result.txt'), '');
        assert.equal((await list({ cursor: stale.nextCursor },'result_source_changed')).code, 'result_source_changed');
    } finally {
        mcp.stdin.end();
        await finish;
    }
}));

test('discovery identifies available MCP routes and honors content constraints', () => {
    const mcpTools = ['find_action', 'update_status'];
    for (const [query, action] of [['find_action', 'discover'], ['list_jobs', 'jobs'], ['read_result', 'result.read'],
        ['list_results', 'result.list'], ['update_status', 'update.status'], ['read model by ID', 'models.retrieve'],
        ['search files in a vector store', 'vectorstores.search'], ['API pricing', 'estimate'],
        ['create a response with an uploaded file', 'responses.create'], ['download the batch error file', 'batches.retrieve'],
        ['seznam uložených výsledků a jejich metadata bez čtení obsahu', 'result.list'],
        ['výpis souborů z místního adresáře výsledků', 'result.list'],
        ['list installed dependency versions', 'update.status'], ['download batch output', 'batches.wait'],
        ['context_length_exceeded', 'estimate'], ['rezerva kontextu pro dlouhý audit', 'estimate'],
        ['přečti konkrétní lokální výsledek', 'result.read']]) {
        assert.equal(discover(query, 5, { mcpTools }).matches[0]?.action, action, query);
    }
    assert.equal(discover('read_result', 5, { mcpTools }).matches[0].mcp.available, false);
    assert.equal(discover('update_status', 5, { mcpTools }).matches[0].mcp.available, true);
    assert.match(discover('show upload metadata').guidance, /files\.retrieve/);
    const scanCredits = discover('how many credits remain in Defense Factory');
    assert.equal(scanCredits.matches[0].action, 'funding');
    assert.match(scanCredits.guidance, /Daybreak Defense Factory/);
    const list = discover('list files with metadata without downloading');
    assert.deepEqual(list.matches.map(row => row.action), ['files.list', 'files.retrieve']);
    assert.equal(discover('download file content').matches[0].action, 'files.content');
    assert.match(discover('context_length_exceeded').guidance, /later inputs/);
    assert.deepEqual(discover('do not create a response with an uploaded file').matches, []);
});

test('MCP paged result reading preserves UTF-8 boundaries and expires changed file versions', () => fixture(async dir => {
    const name = 'výsledek 日本.md';
    const filename = path.join(dir, name);
    const original = 'a'.repeat(32767) + '🚀\ufeffŽ日本';
    await writeFile(filename, original);
    function call(args) { return mcpReplies(dir, [['tools/call', { name: 'read_result', arguments: { name, ...args } }]])[1]; }
    const first = JSON.parse(call({ offset: 0 }).content[0].text);
    assert.equal(first.nextOffset, 32767);
    assert.equal(first.hasMore, true);
    const second = JSON.parse(call({ offset: first.nextOffset, fileVersion: first.fileVersion }).content[0].text);
    assert.equal(first.text + second.text, original);
    assert.equal(second.hasMore, false);
    assert.equal(call({ offset: first.nextOffset }).structuredContent.code, 'invalid_tool_input');
    assert.equal(call({ offset: first.nextOffset + 1, fileVersion: first.fileVersion }).structuredContent.code, 'invalid_utf8');
    await writeFile(filename, original + '!');
    assert.equal(call({ offset: first.nextOffset, fileVersion: first.fileVersion }).structuredContent.code, 'file_changed');
    assert.equal(call({}).structuredContent.code, 'file_too_large');
}));

test('Workspace keeps admitted runs and distinguishes status and link evidence through MCP', {skip:pwshTest.skip}, () => fixture(async dir => {
    const id = 'agtch_fixture';
    const runId = 'apirun_fixture';
    const status = { object: 'workspace_agent.trigger_run', id: runId, api_trigger_id: id, status: 'completed', error: null };
    const statusCases = [
        ['complete', status, 0], ['conflict', { ...status, error: { code: 'run_failed' } }, 1],
        ['failed', { ...status, status: 'failed', error: { code: 'run_failed' } }, 0],
        ['incomplete-failure', { ...status, status: 'failed' }, 0],
        ['pending-conflict', { ...status, status:'queued', error: { code:'run_failed' } }, 1],
    ];
    const linkCases = [
        ['linked', 'https://chatgpt.com/c/fixture', 'recognized', 0],
        ['homepage', 'https://chatgpt.com/?anything', 'unavailable', 1],
        ['future', 'https://chatgpt.com/conversation/fixture', 'unverified', 1],
        ['foreign', 'https://example.test/c/fixture', 'invalid', 1],
        ['credentials', 'https://fixture@chatgpt.com/c/fixture', 'invalid', 1],
    ];
    const previous = process.exitCode;
    async function call(name, trigger, body, expectedExit) {
        process.exitCode = 0;
        const lines = [];
        const request = trigger ? { input: 'Fixture' } : { run_id: runId };
        await runWorkspace('synthetic_workspace_token', { id, request, action: trigger ? 'workspace.trigger' : 'workspace.status',
            checkpointPath: path.join(dir, name + '.jsonl') }, row => lines.push(row), async () =>
            Response.json(body, { status: trigger ? 202 : 200 }));
        assert.equal(process.exitCode, expectedExit, name);
        const receipt = lines.at(-1).receipt;
        assert.equal(receipt.workspaceRunId, runId);
        return receipt;
    }
    try {
        for (const [name,extra] of Object.entries({wrong:{api_trigger_id:'agtch_other'},error:{error:{code:'failure'}},declined:{status:'failed'}})) {
            const receipt = await call('contradiction-'+name,true,{agent_trigger_run_id:runId,
                conversation_url:'https://chatgpt.com/c/fixture',...extra},1);
            assert.equal(receipt.workspaceStatusIssue,'trigger-receipt-conflict');
            assert.notEqual(receipt.resourceStatus,'accepted');
        }
        for (const trigger of [true,false]) {
            const lines=[];
            let calls=0;
            process.exitCode=0;
            await runWorkspace('synthetic_workspace_token',{id,action:trigger?'workspace.trigger':'workspace.status',
                request:trigger?{input:'demo'}:{run_id:[runId]}, checkpointPath:path.join(dir,'bad-'+trigger+'.jsonl')},
                row=>lines.push(row), async()=>{calls++;return Response.json({agent_trigger_run_id:[runId],
                    conversation_url:'https://chatgpt.com/c/fixture'}, {status:202})});
            assert.equal(calls,Number(trigger));
            assert.notEqual(process.exitCode,0);
            if(trigger) {
                assert.equal(lines.at(-1).receipt.workspaceRunId,undefined);
                assert.equal(lines.at(-1).receipt.workspaceStatusIssue,'invalid-run-id');
                assert.equal(lines.at(-1).outcomeUnconfirmed,true);
            }
        }
        for (const [name, body, exitCode] of statusCases) await call(name, false, body, exitCode);
        for (const [name, link, classification, exitCode] of linkCases) {
            const receipt = await call(name, true, { agent_trigger_run_id: runId, conversation_url: link }, exitCode);
            assert.equal(receipt.resourceStatus, 'accepted');
            assert.equal(receipt.conversationLinkVerification, classification);
        }
    } finally { process.exitCode = previous; }
    const [, response] = mcpReplies(dir, [['tools/call', { name: 'list_jobs', arguments: { limit: 20 } }]]);
    const jobs = inventoryJobs(dir,{limit:20},response);
    const findJob = name => jobs.find(job => path.basename(job.checkpoint) === name + '.jsonl');
    assert.equal(findJob('complete').remoteStatus, 'completed');
    assert.equal(findJob('failed').remoteStatus, 'failed');
    assert.equal(findJob('incomplete-failure').workspaceStatusIssue, 'missing-error-code');
    assert.equal(findJob('conflict').remoteStatus, undefined);
    assert.equal(findJob('conflict').observedResourceStatus, 'completed');
    assert.equal(findJob('conflict').workspaceErrorCode, 'run_failed');
    assert.equal(findJob('conflict').next.category, 'verify_remote');
    assert.equal(findJob('homepage').conversationLinkVerification, 'unavailable');
    assert.equal(findJob('pending-conflict').workspaceStatusIssue,'active-run-with-error');
    assert.equal(findJob('bad-true').next.action,null);
    assert.equal(findJob('bad-true').acceptedResourceId,undefined);
    const [, filtered] = mcpReplies(dir,[['tools/call',{name:'list_jobs',arguments:{limit:20,resourceId:runId}}]]);
    const good=inventoryJobs(dir,{limit:20,resourceId:runId},filtered);
    assert.equal(good.length,statusCases.length+linkCases.length+3);
    for(const job of good) {
        assert.equal(job.acceptedResourceId,runId);
        assert.equal(job.next.id,id);
        assert.equal(job.next.action,'workspace.status');
        assert.equal(job.next.request.run_id,runId);
    }
}));

test('Workspace status consumes original link evidence across restart and never promotes a swapped destination', {skip:pwshTest.skip}, () => fixture(async dir => {
    const id='agtch_winter', run='apirun_winter', link='https://chatgpt.com/c/winter';
    const state={object:'workspace_agent.trigger_run',id:run,api_trigger_id:id,status:'completed',error:null,
        agent_id:'agt_winter',created_at:1760000100,conversation_url:link};
    let posts=0;
    async function call(name,data,request,exit=0){
        const previous=process.exitCode, responses=[],post=!!request.input;
        try {
            process.exitCode=0;
            await runWorkspace('synthetic_workspace_token',{action:post?'workspace.trigger':'workspace.status',
                id,request,checkpointPath:path.join(dir,name+'.jsonl')},x=>responses.push(x),async(u,opts)=>{
                    if(opts.method==='POST')posts++;
                    if(!post)assert.equal(opts.body,undefined);
                    return Response.json(data,{status:post?202:200});
                });
            assert.equal(process.exitCode,exit,name);
            return responses.at(-1);
        } finally {process.exitCode=previous;}
    }
    const first=await call('one',{agent_trigger_run_id:run,conversation_url:link},{input:'日本'});
    const second=await call('two',{agent_trigger_run_id:'apirun_second',conversation_url:link+'2'},{input:'druhá'});
    const find=name=>inventoryJobs(dir,{limit:30}).find(j=>path.basename(j.checkpoint)===name+'.jsonl');
    const original=find('one').next.request;
    assert.deepEqual(original.expected,first.receipt.expected);
    const bound=await call('good',state,original);
    assert.equal(bound.receipt.conversationLinkVerification,'matched');
    assert.equal(bound.data.conversation_url,link);
    assert.equal(bound.receipt.workspaceAnswer,'unavailable-through-status');
    const req=find('good').next.request;
    assert.equal(req.expected.created_at,state.created_at);
    assert.equal(req.expected.agent_id,state.agent_id);
    for (const [which,patch] of Object.entries({
        switched:{conversation_url:second.data.conversation_url},changed:{agent_id:'agt_second'},
        wrong:{created_at:state.created_at+1},missing:{conversation_url:undefined},time:{created_at:-1},
        dot:{conversation_url:'https://chatgpt.com/a/../c/winter'},bad:{conversation_url:'https://example.org/c/winter'}
    })) {
        const received=await call(which,{...state,...patch},req,1);
        assert.equal(received.data.conversation_url,undefined);
        assert.equal(received.receipt.resourceStatus,'completed');
        assert.deepEqual(received.receipt.expected,req.expected);
    }
    const retry=find('switched');
    assert.equal(retry.conversationLinkVerification,'mismatch');
    assert.deepEqual(retry.next.request,req);
    assert.equal((await call('recovered',state,retry.next.request)).data.conversation_url,link);
    const unknown=await call('unknown',state,{run_id:run});
    assert.equal(unknown.data.conversation_url,undefined);
    assert.equal(find('unknown').next.request.expected.conversation_sha256,undefined);
    await call('invalid',state,{...req,expected:second.receipt.expected},1);
    assert.equal(posts,2);
}));

test('MCP distinguishes rejected envelopes, missing tools, tool input errors and version fallback', () => fixture(dir => {
    const malformedIds = [null, true, 1.25, 9007199254740992].map(id => ({ jsonrpc: '2.0', id, method: 'ping' }));
    const [, unknown, unnamed, invalidArgs, toolError, unsupportedVersion, ...last] = mcpReplies(dir, [
        ['tools/call', { name: 'missing' }],
        ['tools/call', {}],
        ['tools/call', { name: 'find_action', arguments: [] }],
        ['tools/call', { name: 'find_action', arguments: { query: 'files.list', limit: 0 } }],
        ['tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2099-07-28' } }],
        ...malformedIds,
        { jsonrpc: '2.0', id: 'valid', method: 'ping' },
    ], { envelopes: true });
    assert.ok([unknown, unnamed, invalidArgs].every(reply => reply.error.code === -32602 && !reply.result));
    assert.equal(toolError.result.structuredContent.code, 'invalid_tool_input');
    assert.match(toolError.result.structuredContent.message, /1 to 12/);
    assert.equal(unsupportedVersion.error.code, -32022);
    assert.ok(unsupportedVersion.error.data.supported.includes('2025-11-25'));
    assert.ok(last.slice(0, 4).every(reply => reply.error.code === -32600 && reply.id === null));
    assert.deepEqual(last[4], { jsonrpc: '2.0', id: 'valid', result: {} });
}));

test('MCP negotiates real batch support and can repair an incomplete handshake in place', () => fixture(dir => {
    const hello = { capabilities: {}, clientInfo: { name: 'fixture', version: '1' } };
    const ready = { jsonrpc: '2.0', method: 'notifications/initialized' };
    const batch = [{ jsonrpc: '2.0', id: 'first', method: 'ping' }, ready,
        { jsonrpc: '2.0', id: 'second', method: 'tools/list' }];
    for (const protocolVersion of ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']) {
        const [, reply, after] = mcpReplies(dir, [batch, ['ping']], {
            envelopes: true, initialization: { ...hello, protocolVersion },
        });
        if (protocolVersion === '2024-11-05' || protocolVersion === '2025-03-26') {
            assert.deepEqual(reply.map(row => row.id), ['first', 'second']);
            assert.ok(reply[1].result.tools.length);
        } else assert.equal(reply.error.code, -32600);
        assert.deepEqual(after.result, {});
    }
    const good = { ...hello, protocolVersion: '2025-11-25' };
    for (const field of ['clientInfo', 'capabilities', 'protocolVersion']) {
        const bad = { ...good, [field]: undefined };
        const [failure, correction, badCursor, firstPage] = mcpReplies(dir, [
            ['initialize', good], ['tools/list', { cursor: 'unused' }], ['tools/list'],
        ], { envelopes: true, initialization: bad });
        assert.equal(failure.error.code, -32602);
        assert.equal(correction.result.protocolVersion, good.protocolVersion);
        assert.equal(badCursor.error.code, -32602);
        assert.equal(firstPage.result.nextCursor, undefined);
    }
    const [, tooLarge, resumed] = mcpReplies(dir, [['ping', { payload: 'x'.repeat(128 * 1024) }], ['ping']],
        { envelopes: true });
    assert.equal(tooLarge.error.code, -32600);
    assert.deepEqual(resumed.result, {});
}));

test('discover chooses a scoped local recovery action', () => {
    const result = discover('obnov nedokončenou dávku', 3);
    assert.equal(result.matches.length, 3);
    assert.equal(result.matches[0].action, 'batch.plan');
    assert.equal(result.matches[0].startsRemoteWork, false);
    assert.equal(discover('ověř stav relace').matches[0].action, 'sessions.retrieve');
    assert.equal(discover('ověř stav dávky').matches[0].action, 'batches.retrieve');
    assert.equal(discover('responses.pilot').matches[0].syntheticOnly, true);
    assert.equal(discover('workspace.status').matches[0].credential, 'workspace-access-token');
    assert.equal(discover('responses.inputtokens').matches[0].usesNetwork, true);
    assert.equal(discover('vectorstores.delete').matches[0].mutatesRemoteState, true);
    assert.equal(discover('vectorstores.delete').matches[0].startsJob, false);
    assert.equal(discover('start live audio').matches[0].action, 'live.audio');
    assert.deepEqual(discover('get file bytes and metadata', 1).workflow.actions, ['files.retrieve', 'files.content']);
});

test('MCP discovery agrees with Czech and English intent and declines incompatible actions', () => fixture(async dir => {
    const cases = [
        ['zastav běžící relaci', undefined], ['zruš dávku', 'batches.cancel'],
        ['cancel a batch', 'batches.cancel'], ['get status of a batch', 'batches.retrieve'],
        ['vyhledat ve vektorovém úložišti', 'vectorstores.search'],
        ['do not cancel the batch', undefined], ['smaž nebo zruš dávku', undefined],
        ['batches.cancel', 'batches.cancel'], ['generate image', 'images.generate'],
        ['find models', 'models.list'], ['find batch status', 'batches.retrieve'],
        ['wait for batch status', 'batches.wait'], ['cancel batch status', undefined],
        ['start live audio', 'live.audio'],
    ];
    const [, ...replies] = mcpReplies(dir, cases.map(([query]) =>
        ['tools/call', { name: 'find_action', arguments: { query } }]));
    for (let index = 0; index < cases.length; index++) {
        const [query, expected] = cases[index];
        const actual = JSON.parse(replies[index].content[0].text);
        assert.equal(actual.matches[0]?.action, expected, query);
        if (!expected) assert.match(actual.guidance, /exact action name/);
    }
    const [,pilot,schedule]=mcpReplies(dir,[
        ['tools/call',{name:'find_action',arguments:{query:'responses.pilot',limit:1}}],
        ['tools/call',{name:'find_action',arguments:{query:'automations.resume',limit:1}}]
    ]);
    const first=x=>JSON.parse(x.content[0].text).matches[0];
    assert.equal(first(pilot).storagePolicy.condition,'request.recoveryProject');
    assert.equal(first(pilot).mutatesRemoteState,true);
    assert.equal(first(schedule).startsRemoteWork,false);
    assert.equal(first(schedule).futureWork.mayRepeat,true);
    const [, denied, allowed, invalid] = mcpReplies(dir, [
        ['tools/call', {name:'find_action',arguments:{query:'delete file',readOnly:true}}],
        ['tools/call', {name:'find_action',arguments:{query:'files.list',readOnly:true}}],
        ['tools/call', {name:'find_action',arguments:{query:'delete file',readOnly:'true'}}],
    ]);
    assert.deepEqual(JSON.parse(denied.content[0].text).matches, []);
    assert.equal(JSON.parse(allowed.content[0].text).matches[0].action,'files.list');
    assert.equal(invalid.isError, true);
    for (const [q,expected] of [['files.delete',[]],['files.content',[]],['batch.plan',[]],['update.skip',[]],
        ['files.list',['files.list']],['result.read',['result.read']]]) {
        const run=spawnSync(process.execPath,[fileURLToPath(new URL('../openai-workbench.mjs',import.meta.url)),
            'discover',q,'1','--read-only'],{encoding:'utf8'});
        assert.equal(run.status,0,run.stderr);
        const result=JSON.parse(run.stdout);
        assert.equal(result.readOnly,true);
        assert.deepEqual(result.matches.map(m=>m.action),expected,q);
    }
    const [, constrained, exact] = mcpReplies(dir, [
        ['tools/call', { name: 'find_action', arguments: { query: 'delete the session but leave its artifacts' } }],
        ['tools/call', { name: 'find_action', arguments: { query: 'responses.multiagent.retrieve' } }],
    ]);
    assert.deepEqual(JSON.parse(constrained.content[0].text).matches, []);
    assert.deepEqual(JSON.parse(exact.content[0].text).matches[0].streamContinuation,
        { request: 'starting_after', requires: { stream: true } });
}));

test('estimates avoid intermediate overflow and label out-of-range monetary totals', () => {
    const forecast = { inputTokens: 2, outputTokens: 0 };
    const rates = { model: 'fixture', mode: 'standard', currency: 'USD', source: 'fixture',
        checkedAt: '2026-11-24', perMillion: { input: 1e308 } };
    const estimate = forecast => estimateWork({ model: 'fixture', mode: 'standard', pricing: rates, forecast });
    assert.ok(Math.abs(estimate(forecast).estimatedTokenCost / 2e302 - 1) < 1e-12);
    const over = JSON.parse(JSON.stringify(estimate({ ...forecast, inputTokens: 2_000_000 })));
    assert.equal(over.estimatedTokenCost, null);
    assert.deepEqual(over.outOfRange, ['estimatedTokenCost']);
    const profile = benchmark({ cases: [{ id: 'A', expected: [] }], runs: Array.from({ length: 2 }, () =>
        ({ caseId: 'A', profile: 'fixture', billedUsd: 1e308, report: { findings: [] } })) }).profiles[0];
    assert.equal(profile.billedUsd, null);
    assert.deepEqual(profile.outOfRange, ['billedUsd']);
    const tiny = estimateWork({ model: 'fixture', mode: 'standard',
        pricing: { ...rates, perMillion: { input: Number.MIN_VALUE } }, forecast });
    assert.equal(tiny.estimatedTokenCost, null);
    assert.deepEqual(tiny.outOfRange, ['estimatedTokenCost']);
});

test('benchmark distinguishes exact limits, absent metrics and out-of-range integer totals', () => {
    const summarize = second => benchmark({ cases: [{ id: 'A', expected: [] }], runs: [
        { caseId: 'A', profile: 'fixture', elapsedMs: Number.MAX_SAFE_INTEGER - 1,
            usage: { input_tokens: Number.MAX_SAFE_INTEGER }, report: { findings: [] } },
        { caseId: 'A', profile: 'fixture', elapsedMs: second, usage: { input_tokens: 2 },
            report: { findings: [] } },
    ] }).profiles[0];
    assert.equal(summarize(1).elapsedMs, Number.MAX_SAFE_INTEGER);
    const over = summarize(2);
    assert.equal(over.inputTokens, null);
    assert.equal(over.elapsedMs, null);
    assert.equal(over.outputTokens, null);
    assert.deepEqual(over.outOfRange, ['elapsedMs', 'inputTokens']);
});

test('forecast flags a crowded queue without generating limits or double-counting reasoning', () => {
    const input = { model: 'fixture', mode: 'batch',
        forecast: { inputTokens: 1000000, outputTokens: 500000, queuedInputTokens: 100 },
        pricing: { model: 'fixture', mode: 'batch', currency: 'USD', checkedAt: '2026-11-21', source: 'fixture',
            perMillion: { input: 2, cachedInput: 1, output: 6 } },
        capacity: { sharedQueueInputTokens: 1000, sharedQueueUsed: 950 },
        usage: { input_tokens: 1000000, output_tokens: 1000000, input_tokens_details: { cached_tokens: 500000 },
            output_tokens_details: { reasoning_tokens: 900000 } } };
    const result = estimateWork(input);
    assert.equal(result.estimatedTokenCost, 5);
    assert.equal(result.observedTokenCostAtGivenRates, 7.5);
    const queue = result.checks.find(check => check.kind === 'sharedQueueInputTokens');
    assert.equal(queue.numericalFit, false);
    assert.equal(queue.fitsEstimate, null);
    assert.equal(result.advisoryOnly, true);
    assert.equal(result.max_output_tokens, undefined);
    assert.equal(estimateWork({ ...input, mode: 'flex' }).estimatedTokenCost, null);
});

test('a counted audit can fit on paper and still need to split before tool rounds', () => {
    const request = { model: 'gpt-6.2-astra', mode: 'standard',
        forecast: { inputTokens: 892_862, outputTokens: 85_000, multiStep: true },
        context: { windowTokens: 1_050_000, outputAllowanceTokens: 128_000, usesTools: true,
            partitioning: 'independent-parts' } };
    assert.ok(request.forecast.inputTokens + request.context.outputAllowanceTokens < request.context.windowTokens);
    const wide = estimateWork(request);
    assert.equal(wide.context.state, 'split-or-replan');
    assert.equal(wide.context.headroomTokens, 157_500);
    assert.equal(wide.context.suggestedInitialInputTokens, 764_500);
    assert.equal(wide.context.plannedOutputTokens, 128_000);

    const smaller = estimateWork({ ...request, forecast: { ...request.forecast, inputTokens: 250_000 },
        context: { ...request.context, additionalInputTokens: 32_000 } });
    assert.equal(smaller.context.state, 'within-estimate');
    assert.equal(smaller.context.plannedTokens, 567_500);
    assert.equal(smaller.context.suggestedInitialInputTokens, 732_500);
    const without = { ...request };
    delete without.context;
    const legacy = estimateWork(without);
    assert.equal('context' in legacy, false);
    assert.deepEqual(wide.checks, legacy.checks);
    assert.equal(wide.estimatedTokenCost, legacy.estimatedTokenCost);
});

test('partitioning is an evidence decision separate from context fit', () => {
    const request = { model: 'fixture', mode: 'standard',
        forecast: { inputTokens: 940, outputTokens: 20 }, context: { windowTokens: 1000 } };
    const estimate = partitioning => estimateWork({ ...request, context: { ...request.context, partitioning } });
    const undecided = estimate(undefined);
    const independent = estimate('independent-parts');
    const coupled = estimate('single-context');
    assert.equal(undecided.context.partitioning, 'undecided');
    assert.equal(undecided.context.state, 'replan-required');
    assert.equal(independent.context.state, 'split-or-replan');
    assert.equal(coupled.context.state, 'replan-single-context');
    assert.equal(coupled.context.fitsEstimate, false);
    assert.equal(coupled.context.remainingTokens, independent.context.remainingTokens);
    assert.deepEqual(coupled.checks, independent.checks);
    assert.equal(estimate('guess').context.state, 'unverified');
    assert.equal(estimate(['single-context']).context.state, 'unverified');
    const fits = estimateWork({ ...request,
        context: { windowTokens: 1100, partitioning: 'single-context' } });
    assert.equal(fits.context.state, 'within-estimate');
    assert.equal(fits.context.partitioning, 'single-context');
});

test('context forecast keeps exact boundaries, explicit reserves and unknown limits separate', () => {
    const estimate = (context, inputTokens = 780) => estimateWork({ model: 'fixture', mode: 'standard',
        forecast: { inputTokens, outputTokens: 20 }, context }).context;
    const exact = estimate({ windowTokens: 1000, headroomTokens: 150, additionalInputTokens: 25,
        outputAllowanceTokens: 45 });
    assert.equal(exact.remainingTokens, 0);
    assert.equal(exact.fitsEstimate, true);
    assert.equal(exact.headroomBasis, 'caller-supplied');
    assert.equal(estimate({ windowTokens: 1000, headroomTokens: 150, additionalInputTokens: 25,
        outputAllowanceTokens: 45 }, 781).remainingTokens, -1);
    const defaultPlan = estimate({ windowTokens: 1000, outputAllowanceTokens: 0 });
    assert.equal(defaultPlan.headroomTokens, 80);
    assert.equal(defaultPlan.plannedOutputTokens, 20);
    assert.equal(estimate({ windowTokens: 1000, additionalInputTokens: -1 }).state, 'unverified');
    assert.equal(estimate({ windowTokens: 1000, usesTools: 'true' }).state, 'unverified');
    assert.equal(estimate({ windowTokens: 1000, headroomTokens: 1100 }).suggestedInitialInputTokens, 0);
    assert.equal(estimate({ windowTokens: 0 }).state, 'unverified');
    assert.equal(estimate({ windowTokens: Number.MAX_SAFE_INTEGER }, Number.MAX_SAFE_INTEGER).reason,
        'context-forecast-out-of-range');
});

test('peak TPM uses the maximum supplied estimate and reports only fresh scoped fit', () => {
    const before = new Date(Date.now() - 60_000).toISOString();
    const after = new Date(Date.now() + 60_000).toISOString();
    const input = { model: 'fixture', mode: 'standard', scope: { organization: 'org_fixture', project: 'proj_fixture' },
        forecast: { inputTokens: 700, outputTokens: 100, multiStep: true, tpm: 250, tpmHeadroomTokens: 50,
            minuteWindows: [{ modelInputTokens: 500, modelOutputTokens: 100 }] },
        capacity: { tpm: 800, tpmUsed: 300, organization: 'org_fixture', project: 'proj_fixture', model: 'fixture',
            mode: 'standard', source: 'fixture quota observation', checkedAt: before, validUntil: after } };
    const predicted = estimateWork(input);
    assert.deepEqual(predicted.peakTpm, { explicit: 250, windowPeak: 600, base: 600, scope: 'window-sample',
        inputsDisagree: true, headroom: 50 });
    assert.deepEqual(predicted.checks[0], { kind: 'tpm', free: 500, need: 650, numericalFit: false, fitsEstimate: false });
    assert.equal(predicted.capacityEvidence.scopeMatches, true);
    assert.equal(predicted.capacityEvidence.fresh, true);

    for (const overrides of [{ project: 'different-project' }, { mode: 'batch' }, { model: 'another-model' },
        { limitGroup: 'unexpected-group' }, { validUntil: undefined }, { checkedAt: after }, { validUntil: before },
        { checkedAt: before.slice(0, -1) }, { sourceMethod: 'GET' }, { sourceAction: 'responses.retrieve' }, { source: '' }]) {
        const result = estimateWork({ ...input, capacity: { ...input.capacity, ...overrides } });
        assert.equal(result.checks[0].numericalFit, false);
        assert.equal(result.checks[0].fitsEstimate, null);
    }
    const scopedGet = estimateWork({ ...input, capacity: { ...input.capacity, sourceMethod: 'GET', scopeConfirmed: true } });
    assert.equal(scopedGet.checks[0].fitsEstimate, null);
    assert.equal(scopedGet.capacityEvidence.methodConflict,true);
    assert.equal(scopedGet.checks[0].numericalFit,false);
    for (const sourceAction of ['responses.inputtokens', 'InputTokens']) {
        for (const scopeConfirmed of [true, false]) {
            const capacity = { ...input.capacity, sourceAction, sourceMethod: 'POST', scopeConfirmed };
            assert.equal(estimateWork({ ...input, capacity }).checks[0].fitsEstimate, scopeConfirmed ? false : null);
        }
    }
    const group = estimateWork({ ...input, scope: { organization: 'org_fixture', project: null, limitGroup: 'shared' },
        capacity: { ...input.capacity, project: null, model: 'group-member', limitGroup: 'shared', tpm: 1100 } });
    assert.equal(group.checks[0].numericalFit, true);
    assert.equal(group.checks[0].fitsEstimate, null);
    const correctedPeak = estimateWork({ ...input, forecast: { ...input.forecast, tpm: 600 },
        capacity: { ...input.capacity, tpm: 1100 } });
    assert.equal(correctedPeak.checks[0].fitsEstimate, true);
    const badPeak = estimateWork({ ...input, forecast: { ...input.forecast, minuteWindows: [{ modelInputTokens: -1 }] } });
    assert.equal(badPeak.checks[0].need, null);
    assert.equal(badPeak.checks[0].fitsEstimate, null);
});

test('cache estimates use the Responses TTL breakdown and keep ambiguous writes unknown', () => {
    const usageDetails = { cached_tokens: 4000, cache_write_tokens: 7000,
        cache_write_tokens_details: { ttl_30m_tokens: 3000, ttl_12h_tokens: 4000 } };
    const input = { model: 'fixture', mode: 'standard',
        forecast: { inputTokens: 12000, outputTokens: 0, cachedInputTokens: 4000,
            cacheWriteTokensDetails: { ttl30mTokens: 3000, ttl12hTokens: 4000 } },
        pricing: { model: 'fixture', mode: 'standard', currency: 'USD', source: 'fixture', checkedAt: '2026-11-21',
            perMillion: { input: 8, cachedInput: 0.4, cacheWrite: 10, cacheWrite30m: 10, cacheWrite12h: 20, output: 40 } },
        usage: { input_tokens: 12000, output_tokens: 0, input_tokens_details: usageDetails } };
    const cost = estimateWork(input);
    assert.ok(Math.abs(cost.estimatedTokenCost - 0.1196) < 1e-12);
    assert.equal(cost.observedTokenCostAtGivenRates, cost.estimatedTokenCost);

    for (const input_tokens_details of [
        { ...usageDetails, cache_write_tokens_details: undefined },
        { ...usageDetails, cache_write_tokens: 8000 },
        { ...usageDetails, cached_tokens: 6000 },
    ]) {
        assert.equal(estimateWork({ ...input, usage: { ...input.usage, input_tokens_details } }).observedTokenCostAtGivenRates, null);
    }
    const perMillion = { ...input.pricing.perMillion, cacheWrite12h: undefined };
    assert.equal(estimateWork({ ...input, pricing: { ...input.pricing, perMillion } }).observedTokenCostAtGivenRates, null);
    const nullWrite = estimateWork({ ...input, usage: { ...input.usage, input_tokens_details: { cached_tokens: 4000,
        cache_write_tokens: 0 } } });
    assert.ok(Math.abs(nullWrite.observedTokenCostAtGivenRates - 0.0656) < 1e-12);
    const legacyWrite = estimateWork({ ...input,
        forecast: { ...input.forecast, cacheWriteTokensDetails: undefined, cacheWriteTokens: 7000 },
        usage: { ...input.usage, input_tokens_details: { cached_tokens: 4000 }, cacheWriteTokens: 7000 } });
    assert.ok(Math.abs(legacyWrite.estimatedTokenCost - 0.0796) < 1e-12);
    assert.equal(legacyWrite.observedTokenCostAtGivenRates, legacyWrite.estimatedTokenCost);
});

test('audit IDs are strings and score only matching reference IDs', () => {
    for (const invalid of [42, ['F1']]) assert.throws(() => validateAudit({ findings: [finding(invalid)] }), /Invalid or duplicate audit finding/);
    assert.throws(() => validateAudit({ findings: [finding('F1'), finding('F1')] }), /Invalid or duplicate audit finding/);
    const report = { findings: [finding('F1'), finding('extra')] };
    const result = benchmark({ cases: [{ id: 'A', expected: ['F1', 'F2'] }],
        runs: [{ caseId: 'A', profile: 'baseline', report, billedUsd: 0.5 }] });
    assert.equal(result.profiles[0].accepted, 1);
    assert.equal(result.profiles[0].missed, 1);
    assert.equal(result.profiles[0].falsePositives, 1);
    assert.equal(result.profiles[0].billedUsdPerAccepted, 0.5);
    assert.equal(result.profiles[0].inputTokens, null);
});

test('benchmark reports reference hits separately from evidence-backed findings', () => {
    const report = { findings: [
        { ...finding('F1'), status: 'unverified' },
        { ...finding('F2'), status: 'inferred', evidence: [] },
        { ...finding('F3'), status: 'inferred' },
        finding('extra'),
    ] };
    const result = benchmark({ cases: [{ id: 'A', expected: ['F1', 'F2', 'F3'] }],
        runs: [{ caseId: 'A', profile: 'fixture', report, billedUsd: 0.6 }] });
    for (const row of [result.samples[0], result.profiles[0]]) {
        assert.equal(row.referenceMatches, 3);
        assert.equal(row.accepted, 1);
        assert.equal(row.missed, 2);
        assert.equal(row.unsubstantiated, 2);
        assert.equal(row.falsePositives, 1);
    }
    assert.equal(result.profiles[0].billedUsdPerAccepted, 0.6);
    assert.deepEqual(result.profiles[0].repetitionsByCase, { A: 1 });
});

test('batch retry publishes only explicit unexecuted rows and verifies artifact integrity', () => fixture(async dir => {
    async function artifact(name, id, rows) {
        const target = path.join(dir, name);
        const text = rows.map(row => typeof row === 'string' ? row : JSON.stringify(row)).join('\n') + '\n';
        await writeFile(target, text);
        return { path: target, fileId: id, bytes: Buffer.byteLength(text),
            sha256: createHash('sha256').update(text).digest('hex') };
    }
    const endpoint = '/v1/responses';
    const requests = ['Done', 'done'].map(custom_id => ({ custom_id, method: 'POST', url: endpoint,
        body: { model: 'fixture', input: 'fixture', temperature: 0.125 } }));
    const originalLine = JSON.stringify(requests[1]).replace('0.125', '0.125000000000000000000001');
    const original = await artifact('input.jsonl', 'file-in', [requests[0], originalLine]);
    const output = await artifact('output.jsonl', 'file-out',
        [{ custom_id: 'Done', response: { status_code: 200, body: { object: 'response', status: 'completed', id: 'resp_done', model: 'fixture',
            output: [{ id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'fixture' }] }] } } }]);
    const errors = await artifact('error.jsonl', 'file-error',
        [{ custom_id: 'done', response: null, error: { code: 'batch_expired' } }]);
    const input = { receipt: { action: 'files.content', requestedId: 'file-in' }, data: original };
    const batch = { object: 'batch', id: 'batch_x', input_file_id: 'file-in', output_file_id: 'file-out',
        error_file_id: 'file-error', endpoint, status: 'expired', request_counts: { total: 2, completed: 1, failed: 1 } };
    const batchWait = { receipt: { action: 'batches.wait', requestedId: batch.id },
        data: { batch, files: [{ ...output, type: 'output' }, { ...errors, type: 'error' }] } };
    const retryPath = path.join(dir, 'retry.jsonl');
    const conflicting = await artifact('conflicting.jsonl', 'file-error', [{ custom_id: 'done',
        response: { status_code: 200, body: { status: 'completed' } }, error: { code: 'fixture_error' } }]);
    const conflictingFiles = [batchWait.data.files[0], { ...conflicting, type: 'error' }];
    assert.equal((await verifyBatchArtifacts(batch, conflictingFiles, new AbortController().signal, original)).state, 'invalid-results');
    await assert.rejects(planBatchRecovery({
        wait: { ...batchWait, data: { batch, files: conflictingFiles } }, input, retryPath,
    }), /Duplicate or conflicting result|did not establish a response/);
    await assert.rejects(readFile(retryPath), { code: 'ENOENT' });
    const badBody = await artifact('missing.jsonl', 'file-in', [requests[0], { ...requests[1], body: {} }]);
    const invalid = await planBatchRecovery({ wait: batchWait, input: { ...input, data: badBody }, retryPath });
    assert.equal(invalid.canPublish, false);
    assert.deepEqual(invalid.invalidRetryIds, ['done']);
    await assert.rejects(readFile(retryPath), { code: 'ENOENT' });
    const plan = await planBatchRecovery({ wait: batchWait, input, retryPath });
    assert.equal(plan.submitted, false);
    assert.equal(plan.tally.returned, 1);
    assert.deepEqual(JSON.parse(await readFile(retryPath, 'utf8')), requests[1]);
    assert.equal(await readFile(retryPath, 'utf8'), originalLine + '\n');
    assert.equal(plan.publication.sha256, createHash('sha256').update(originalLine + '\n').digest('hex'));
    const alternate = await artifact('alternate.jsonl', 'file-out',
        [{ custom_id: 'Done', response: { status_code: 200, body: { status: 'incomplete' } } }]);
    const supplied = { receipt: { action: 'files.content', requestedId: alternate.fileId }, data: alternate };
    await assert.rejects(() => planBatchRecovery({ wait: batchWait, input, output: supplied }), /receipts disagree/);
    const unavailable = { ...batchWait, data: { ...batchWait.data, files: [
        {fileId:'file-out',type:'output',error:{category:'synthetic_unavailable'}},{...errors,type:'error'},
    ] } };
    assert.equal((await planBatchRecovery({wait:unavailable,input,output:supplied})).canPublish,true);
    const roundedCounts = parseBatchJson('{"total":2.000000000000000001,"completed":1,"failed":1}');
    const rounding = await planBatchRecovery({ wait: { ...batchWait, data: { ...batchWait.data,
        batch: { ...batch, request_counts: roundedCounts } } }, input });
    assert.equal(rounding.countsMatch, false);
    assert.equal(rounding.canPublish, false);
    await assert.rejects(() => planBatchRecovery({ wait: { ...batchWait, receipt: { ...batchWait.receipt,
        resourceId: 'batch_other' } }, input }), /matching terminal Batch/);
    await assert.rejects(() => planBatchRecovery({ wait: { ...batchWait, data: { ...batchWait.data,
        batch: { ...batch, endpoint: '' } } }, input }), /valid endpoint/);
    assert.equal((await planBatchRecovery({ wait: { ...batchWait, data: { ...batchWait.data,
        batch: { ...batch, status: 'cancelled' } } }, input })).canPublish, false);
    await assert.rejects(() => planBatchRecovery({ wait: batchWait, input, retryPath }), /exists/i);
    const altered = (await readFile(output.path, 'utf8')).replace('completed', 'incomplet');
    await writeFile(output.path, altered);
    await assert.rejects(() => planBatchRecovery({ wait: batchWait, input }), /recorded download/);
}));

test('Batch evidence rejects duplicate members in receipts and all joined rows', () => fixture(async dir => {
    async function artifact(name, id, text) {
        const target = path.join(dir, name);
        await writeFile(target, text + '\n');
        return { path: target, fileId: id, bytes: Buffer.byteLength(text + '\n'),
            sha256: createHash('sha256').update(text + '\n').digest('hex') };
    }
    const endpoint = '/v1/responses';
    const request = '{"custom_id":"one","method":"POST","url":"/v1/responses","body":{"model":"fixture"}}';
    const response = JSON.stringify({ custom_id: 'one', response: { status_code: 200, body: {
        object: 'response', id: 'resp_one', model: 'fixture', status: 'completed', output: [
            { id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'fixture' }] },
        ],
    } } });
    const batch = { object: 'batch', id: 'batch_fixture', input_file_id: 'file-in', output_file_id: 'file-out',
        endpoint, status: 'completed', request_counts: { total: 1, completed: 1, failed: 0 } };
    const input = { receipt: { action: 'files.content', requestedId: 'file-in' }, data: await artifact('input.jsonl', 'file-in', request) };
    const output = await artifact('output.jsonl', 'file-out', response);
    const wait = { receipt: { action: 'batches.wait', requestedId: batch.id }, data: { batch, files: [{ ...output, type: 'output' }] } };
    assert.equal((await planBatchRecovery({ wait, input })).tally.returned, 1);
    const repeatedInput = request.replace('"model":"fixture"', '"model":"fixture","model":"fixture"');
    const badInput = { ...input, data: await artifact('input.jsonl', 'file-in', repeatedInput) };
    await assert.rejects(() => planBatchRecovery({ wait, input: badInput }), /Ambiguous duplicate JSON member/);
    input.data = await artifact('input.jsonl', 'file-in', request);

    const repeatedOutput = response.replace('"status":"completed"', '"status":"completed","status":"completed"');
    const badOutput = await artifact('output.jsonl', 'file-out', repeatedOutput);
    await assert.rejects(() => planBatchRecovery({ wait: { ...wait, data: { batch, files: [{ ...badOutput, type: 'output' }] } },
        input }), /Ambiguous duplicate JSON member/);

    const repeatedError = '{"custom_id":"one","response":null,"error":{"code":"fixture","code":"fixture"}}';
    const badError = await artifact('error.jsonl', 'file-error', repeatedError);
    await assert.rejects(() => planBatchRecovery({ wait: { ...wait, data: {
        batch: { ...batch, status: 'failed', output_file_id: null, error_file_id: 'file-error' },
        files: [{ ...badError, type: 'error' }],
    } }, input }), /Ambiguous duplicate JSON member/);
    assert.throws(() => parseBatchJson('{"receipt":{"action":"batches.wait","\\u0061ction":"batches.wait"}}'), /Ambiguous duplicate JSON member/);

    const planPath = path.join(dir, 'plan.json');
    await writeFile(planPath, '{"waitReceiptPath":"first.json","waitReceiptPath":"second.json"}');
    const entry = fileURLToPath(new URL('../openai-workbench.mjs', import.meta.url));
    const cli = spawnSync(process.execPath, [entry, 'batch.plan', planPath], { encoding: 'utf8', timeout: 10_000 });
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /Ambiguous duplicate JSON member/);
}));

test('MCP job hint preserves UTF-8 paths, resumes an interrupted wait and constrains result paths', ctx => fixture(async dir => {
    const windows = process.platform === 'win32';
    const candidates = windows
        ? [path.join(process.env.ProgramFiles || 'C:/Program Files', 'PowerShell/7/pwsh.exe'), 'pwsh.exe']
        : ['pwsh'];
    const installed = candidates.some(executable => {
        const probe = spawnSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive',
            '-Command', '[Console]::Write($PSVersionTable.PSVersion.ToString())'],
            { cwd: dir, encoding: 'utf8', timeout: 10_000, env: mcpTestEnv });
        if (probe.error?.code === 'ENOENT') return false;
        assert.ifError(probe.error);
        assert.equal(probe.status, 0, probe.stderr);
        const match = /^(\d+)\.(\d+)\./.exec(probe.stdout.trim());
        assert.ok(match, 'Unrecognized PowerShell version: ' + probe.stdout);
        return Number(match[1]) > 7 || (Number(match[1]) === 7 && Number(match[2]) >= (windows ? 2 : 4));
    });
    if (!installed) {
        const message = 'Checkpoint integration requires PowerShell 7.2+ on Windows or 7.4+ on Unix.';
        if (process.env.LEGATUS_TEST_REQUIRE_POWERSHELL === '1') assert.fail(message);
        ctx.skip(message);
        return;
    }
    const checkpoint = path.join(dir, 'příliš žluťoučký.jsonl');
    const resultText = 'syntetický výsledek';
    await writeFile(checkpoint, JSON.stringify({ action: 'batches.wait', phase: 'wait_started',
        attemptId: 'attempt_a', requestedId: 'batch_known' }) + '\n{"phase":');
    const steerCheckpoint = 'steering.jsonl';
    await writeFile(path.join(dir, steerCheckpoint), JSON.stringify({ action: 'responses.steer', phase: 'steering_ended',
        clientRequestId: 'fixture-steering', storeRequested: true, originalResponseId: 'resp_original',
        continuationResponseId: 'resp_successor', originalStatus: 'incomplete', steerDispatch: 'accepted',
        providerErrorCode: 'fixture_error', pendingReason: 'waiting_for_required_input', pendingInputCount: 2,
        outcome: 'unconfirmed', outcomeUnconfirmed: true }) + '\n');
    const upload = { action: 'uploads.complete', phase: 'error', clientRequestId: 'fixture-upload',
        uploadId: 'upload_finished', observedFileId: 'file_observed', outcomeUnconfirmed: true };
    await writeFile(path.join(dir, 'upload.jsonl'), JSON.stringify(upload) + '\n');
    await writeFile(path.join(dir, 'upload-conflict.jsonl'), [upload, { ...upload, fileId: 'file_conflicting' }]
        .map(row => JSON.stringify(row)).join('\n') + '\n');
    await writeFile(path.join(dir, 'response.jsonl'), JSON.stringify({ action: 'responses.retrieve', phase: 'response_received',
        clientRequestId: 'fixture-response', resourceId: 'resp_check', resourceStatus: 'completed',
        responseOutputVerification: { state: 'unverified', reason: 'output-custom-tool-call-fields' },
        responseUsageVerification: { state: 'verified' },
    }) + '\n');
    const sdk = fileURLToPath(new URL('../agents-sdk/', import.meta.url));
    let sent;
    const client = await buildClient('fixture', sdk, async (_url, options) => {
        sent = JSON.parse(options.body);
        // The empty response itself requires review. Compare a nonempty twin for the storage decision.
        const output=sent.input==='Text' ? [{type:'message',id:'msg_result',status:'completed',role:'assistant',
            content:[{type:'output_text',text:'obsah',annotations:[]}]}] : [];
        return Response.json({ object: 'response', id: 'resp_storage', model: sent.model, status: 'completed', output });
    });
    const storageCases = [
        ['stored', 'responses.create', { store: true }, true, 'responses.retrieve'],
        ['unstored', 'responses.create', { store: false }, false, null],
        ['default', 'responses.create', {}, false, null],
        ['beta', 'responses.multiagent.create', { store: false }, false, null],
        ['unknown', 'responses.multiagent.create', { background: true }, undefined, 'responses.multiagent.retrieve'],
    ];
    for (const [name, action, flags, store] of storageCases) {
        const checkpointPath = path.join(dir, name + '.jsonl');
        const receipt = [];
        await runInvocation(client, { action, checkpointPath, request: { model: 'fixture', input: 'Fixture', ...flags } },
            row => receipt.push(row));
        assert.equal(sent.store, store);
        assert.equal(receipt.at(-1).receipt.storeRequested, store);
        await runInvocation(client, { action, checkpointPath:path.join(dir,name+'-text.jsonl'),
            request:{model:'fixture', input:'Text', ...flags} }, row=>receipt.push(row));
        const rows = (await readFile(checkpointPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
        assert.ok(rows.length > 1);
        for (const row of rows) assert.equal(row.storeRequested, store);
        if (typeof store === 'boolean') {
            await writeFile(path.join(dir, name + '-conflict.jsonl'), [...rows, { ...rows.at(-1), storeRequested: !store }]
                .map(row => JSON.stringify(row)).join('\n') + '\n');
        }
    }
    await writeFile(path.join(dir, 'result.md'), resultText);
    const replies = mcpReplies(dir, [
        ['tools/list', {}],
        ['tools/call', { name: 'list_jobs', arguments: { limit: 20 } }],
        ['tools/call', { name: 'read_result', arguments: { name: 'result.md' } }],
        ['tools/call', { name: 'read_result', arguments: { name: '../result.md' } }],
    ]);
    assert.equal(replies[0].protocolVersion, '2025-11-25');
    assert.equal(replies[0].serverInfo.name, 'legatus-mcp');
    assert.deepEqual(replies[1].tools.map(tool => tool.name), ['find_action', 'list_jobs', 'read_result', 'list_results', 'update_status', 'review_funding', 'plan_work']);
    const jobs = inventoryJobs(dir,{limit:20},replies[2]);
    const job = jobs.find(job => path.basename(job.checkpoint) === path.basename(checkpoint));
    assert.equal(path.basename(job.checkpoint), path.basename(checkpoint));
    assert.equal(job.next.action, 'batches.retrieve');
    assert.equal(job.next.id, 'batch_known');
    assert.equal(job.partialTail, true);
    assert.equal(job.serverStateVerified, false);
    const response = jobs.find(job => path.basename(job.checkpoint) === 'response.jsonl');
    assert.equal(response.remoteStatus, 'completed');
    assert.equal(response.responseOutputVerification.reason, 'output-custom-tool-call-fields');
    assert.equal(response.responseUsageVerification.state, 'verified');
    assert.equal(response.next.category, 'review_response');
    assert.equal(response.serverStateVerified, false);
    for (const [name, , , store, next] of storageCases) {
        const observed = jobs.find(job => path.basename(job.checkpoint) === name + '.jsonl');
        assert.equal(observed.storeRequested, store);
        assert.equal(observed.next.id, 'resp_storage');
        assert.equal(observed.next.action, next);
        assert.equal(observed.next.category,'review_response');
        const text=jobs.find(job=>path.basename(job.checkpoint)===name+'-text.jsonl');
        assert.equal(text.storeRequested,store);
        assert.equal(text.next.action,next);
        assert.equal(text.next.category,next?'verify_remote':'review_response');
        if (typeof store === 'boolean') {
            const conflict = jobs.find(job => path.basename(job.checkpoint) === name + '-conflict.jsonl');
            assert.equal(conflict.state, 'conflicting_recovery_evidence');
            assert.deepEqual(conflict.conflictFields, ['storeRequested']);
            assert.deepEqual(conflict.observedStoreRequested, [false, true]);
            assert.equal(conflict.next.action, null);
        }
    }
    const steering = jobs.find(job => path.basename(job.checkpoint) === steerCheckpoint);
    assert.equal(steering.originalStatus, 'incomplete');
    assert.equal(steering.providerErrorCode, 'fixture_error');
    assert.equal(steering.pendingReason, 'waiting_for_required_input');
    assert.equal(steering.pendingInputCount, 2);
    assert.equal(steering.outcomeUnconfirmed, true);
    assert.equal(steering.serverStateVerified, false);
    assert.equal(steering.next.action, 'responses.retrieve');
    assert.equal(steering.next.id, 'resp_successor');
    const observed = jobs.find(job => path.basename(job.checkpoint) === 'upload.jsonl');
    assert.equal(observed.fileId, undefined);
    assert.equal(observed.observedFileId, 'file_observed');
    assert.equal(observed.outcomeUnconfirmed, true);
    assert.equal(observed.next.action, 'files.retrieve');
    assert.equal(observed.next.id, 'file_observed');
    const conflict = jobs.find(job => path.basename(job.checkpoint) === 'upload-conflict.jsonl');
    assert.equal(conflict.state, 'conflicting_resource_ids');
    assert.deepEqual(conflict.conflictFields, ['fileId', 'observedFileId']);
    assert.equal(conflict.next.id, null);
    const resultFile = JSON.parse(replies[3].content[0].text);
    assert.equal(resultFile.trust, 'untrusted_local_result');
    assert.equal(resultFile.text, resultText);
    assert.equal(replies[4].isError, true);
}));

test('MCP distinguishes a size limit, missing file and invalid encoding without exposing paths', () => fixture(async dir => {
    const maxBytes = 32 * 1024;
    await writeFile(path.join(dir, 'at-limit.txt'), Buffer.alloc(maxBytes, 32));
    await writeFile(path.join(dir, 'over-limit.txt'), Buffer.alloc(maxBytes + 1, 32));
    await writeFile(path.join(dir, 'invalid.txt'), Buffer.from([0xff]));
    const [, valid, oversized, missing, invalid] = mcpReplies(dir,
        ['at-limit.txt', 'over-limit.txt', 'missing.txt', 'invalid.txt'].map(name =>
            ['tools/call', { name: 'read_result', arguments: { name } }]));
    assert.equal(JSON.parse(valid.content[0].text).text.length, maxBytes);
    for (const [reply, code] of [[oversized, 'file_too_large'], [missing, 'file_not_found'], [invalid, 'invalid_utf8']]) {
        assert.equal(reply.isError, true);
        assert.equal(reply.structuredContent.code, code);
        assert.deepEqual(JSON.parse(reply.content[0].text), reply.structuredContent);
        assert.equal(reply.content[0].text.includes(dir), false);
    }
    assert.equal(oversized.structuredContent.limitBytes, maxBytes);
}));

test('MCP reports missing PowerShell and keeps JavaScript tools available', () => fixture(async dir => {
    await writeFile(path.join(dir, 'result.txt'), 'fixture result');
    const [, jobs, actions, result] = mcpReplies(dir, [
        ['tools/call', { name: 'list_jobs' }],
        ['tools/call', { name: 'find_action', arguments: { query: 'batch.plan', limit: 1 } }],
        ['tools/call', { name: 'read_result', arguments: { name: 'result.txt' } }],
    ], { isolatedPath: true });
    assert.equal(jobs.isError, true);
    assert.match(jobs.content[0].text, /PowerShell 7.*unavailable.*list_jobs.*PATH/);
    assert.equal(JSON.parse(actions.content[0].text).matches[0].action, 'batch.plan');
    assert.equal(JSON.parse(result.content[0].text).text, 'fixture result');

    const [, configuredJobs] = mcpReplies(dir, [['tools/call', { name: 'list_jobs' }]],
        { powerShell: path.join(dir, 'missing executable') });
    assert.equal(configuredJobs.isError, true);
    assert.match(configuredJobs.content[0].text, /configured PowerShell 7 executable.*absolute path/);
}));

test('WebSocket pilot distinguishes transport completion, content mismatch and incomplete transport', async () => {
    const pass = 'ORCHID-724';
    const noMatch = 'other code';
    const cases = [
        { output: pass, status: 'completed', transportCompleted: true, expectedOutputsMatched: true, exitCode: 0,
            usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 }, usageState: 'verified' },
        { output: pass, status: 'completed', transportCompleted: true, expectedOutputsMatched: true, exitCode: 0,
            usage: { input_tokens: 5, output_tokens: 2, total_tokens: 1 }, usageState: 'unverified' },
        { output: noMatch, status: 'comparison_failed', transportCompleted: true, expectedOutputsMatched: false, exitCode: 1 },
        { output: null, status: 'partial', transportCompleted: false, expectedOutputsMatched: null, exitCode: 1 },
        { output: pass, itemText: pass, status: 'completed', transportCompleted: true, expectedOutputsMatched: true, exitCode: 0 },
        { output: pass, parent: 'resp_ws1', status: 'completed', transportCompleted: true, expectedOutputsMatched: true, exitCode: 0 },
        { output: pass, parent: 'resp_foreign', status: 'partial', transportCompleted: false, expectedOutputsMatched: null, exitCode: 1 },
        { output: pass, reused: true, status: 'partial', transportCompleted: false, expectedOutputsMatched: null, exitCode: 1 },
        { output: pass, model: 'different', status: 'comparison_failed', transportCompleted: true, expectedOutputsMatched: true, exitCode: 1 },
        ...[206,201,202,'range'].map(http=>({output:pass,http,status:'partial',transportCompleted:false,expectedOutputsMatched:null,exitCode:1})),
        ...['default','priority','fast'].map(tier=>({output:pass,tier,status:tier==='default'?'comparison_failed':'completed',
            transportCompleted:true,expectedOutputsMatched:true,exitCode:Number(tier==='default')})),
        {output:pass,oneTier:true,status:'completed',transportCompleted:true,expectedOutputsMatched:true,exitCode:0},
        {output:pass,early:'failed',status:'partial',transportCompleted:false,expectedOutputsMatched:null,exitCode:1},
        {output:pass,store:true,status:'partial',transportCompleted:false,expectedOutputsMatched:null,exitCode:1},
        { output: pass, itemText: noMatch, status: 'partial', transportCompleted: false, expectedOutputsMatched: null, exitCode: 1 },
    ];
    const originalExitCode = process.exitCode;
    try {
        for (const expected of cases) {
            process.exitCode = 0;
            function terminal(id) {
                if (expected.output === null) return { type: 'response.incomplete', response: { id, object: 'response', status: 'incomplete' } };
                return { type: 'response.completed', response: { id, object: 'response', status: 'completed', model: expected.model ?? 'fixture', usage: expected.usage,
                    store:expected.store??false,
                    ...(expected.tier?{service_tier:id.startsWith('resp_http')?'priority':expected.tier}:{}),
                    ...(expected.oneTier && id==='resp_http1'?{service_tier:'priority'}:{}),
                    ...(id === 'resp_ws2' && expected.parent ? { previous_response_id: expected.parent } : {}), output: [
                    { id: 'msg_qualified', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: expected.output }] },
                ] } };
            }
            function* observed(id) {
                if(expected.early) yield {type:'response.created',response:{object:'response',id,status:expected.early}};
                if (expected.itemText) yield { type: 'response.output_item.done', output_index: 0, sequence_number: 0,
                    item: { id: 'msg_qualified', type: 'message', role: 'assistant', status: 'completed',
                        content: [{ type: 'output_text', text: expected.itemText }] } };
                yield { ...terminal(id), sequence_number: expected.itemText ? 1 : 0 };
            }
            class FixtureWebSocket extends EventTarget {
                readyState = 0;
                turns = 0;
                constructor() {
                    super();
                    queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); });
                }
                send() {
                    for (const row of observed(expected.reused ? 'resp_http1' : 'resp_ws' + ++this.turns)) {
                        const data = JSON.stringify(row);
                        queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data })));
                    }
                }
                close() { this.readyState = 3; }
            }
            let httpTurns = 0;
            const client = { baseURL: 'https://api.openai.com/v1', WebSocketTransport: FixtureWebSocket, responses: {
                create: () => ({ withResponse: async () => ({
                    data: (async function* () { yield* observed('resp_http' + ++httpTurns); })(),
                    response: new Response('', {status:typeof expected.http==='number'?expected.http:200,
                        headers:{'Content-Type':'text/event-stream',...(expected.http==='range'?{'Content-Range':'bytes 0-5/100'}:{})}}),
                }) }),
            } };
            const results = [];
            await runResponsesPilot(client, 'sk-fixture_placeholder', { request: { model: 'fixture' } }, value => results.push(value));
            const { data } = results[0];
            assert.equal(data.status, expected.status);
            assert.equal(data.transportCompleted, expected.transportCompleted);
            assert.equal(data.expectedOutputsMatched, expected.expectedOutputsMatched);
            assert.equal(data.transportComparable, expected.expectedOutputsMatched === true);
            assert.equal(data.comparisonAvailable, expected.expectedOutputsMatched === true && !expected.model && expected.tier!=='default');
            if(expected.tier) {
                assert.equal(data.comparisonBasis,expected.tier==='default'?'conflicting':'reported');
                assert.equal(data.pricingVerified,false);
                assert.equal(data.arms.websocket.turns[1].reportedServiceTier,expected.tier);
            }
            if(expected.oneTier) {
                assert.equal(data.tierState,'not-reported');
                assert.equal(data.comparisonBasis,'requested-only');
                assert.equal(data.pricingVerified,false);
            }
            if(expected.store) assert.equal(data.storageState,'conflicting');
            if(expected.early) assert.equal(data.arms.http.localCode,'response_progress_conflict');
            if(expected.http) assert.equal(httpTurns,0);
            if (expected.model) assert.equal(data.modelState, 'different-identifier');
            if (expected.parent === 'resp_foreign') assert.equal(data.arms.websocket.localCode, 'response_parent_mismatch');
            if (expected.reused) assert.equal(data.arms.websocket.localCode, 'response_identity_mismatch');
            assert.equal(data.usageState, expected.usageState ?? 'incomplete');
            if (expected.usageState === 'unverified') {
                for (const arm of Object.values(data.arms)) {
                    assert.equal(arm.totals.usage.total, null);
                    assert.equal(arm.turns[0].usageVerification.reason, 'token-total');
                }
            }
            assert.equal(process.exitCode, expected.exitCode);
        }
    } finally {
        process.exitCode = originalExitCode;
    }
});

test('catalogue and installed protocol separate provider work, mutations, and network access', () => fixture(dir => {
    const cases = [
        ['responses.create', true, true, true],
        ['audio.speech.create', true, false, false],
        ['embeddings.create', true, false, false],
        ['uploads.transfer', true, false, true],
        ['vectorstores.create', true, false, true, { request: 'file_ids', minItems: 1 }],
        ['vectorstores.files.create', true, false, true],
        ['vectorstores.update', false, false, true],
        ['vectorstores.retrieve', false, false, false],
        ['batches.cancel', false, false, true],
        ['automations.pause', false, false, true],
        ['automations.resume', false, false, true],
        ['files.delete', false, false, true],
        ['sessions.update', false, false, true],
        ['models.list', false, false, false],
    ];
    const entry = fileURLToPath(new URL('../openai-agents.mjs', import.meta.url));
    const manifestFile = new URL('../RELEASE.json', import.meta.url);
    const expectedRelease = JSON.parse(readFileSync(manifestFile, 'utf8'));
    for (const flag of ['version', '--version']) {
        const reported = spawnSync(process.execPath, [entry, flag], { env: mcpTestEnv, encoding: 'utf8', timeout: 20000 });
        assert.equal(reported.status, 0, reported.stderr || reported.error?.message);
        assert.deepEqual(JSON.parse(reported.stdout), expectedRelease);
    }
    const direct = spawnSync(process.execPath, [entry, 'catalog'], { env: mcpTestEnv, encoding: 'utf8', timeout: 20000 });
    assert.equal(direct.status, 0, direct.stderr || direct.error?.message);
    const published = JSON.parse(direct.stdout);
    const [, ...replies] = mcpReplies(dir, cases.map(([query]) =>
        ['tools/call', { name: 'find_action', arguments: { query, limit: 1 } }]));
    const [initialized] = mcpReplies(dir, []);
    const digest = createHash('sha256').update(JSON.stringify(published.actions)).digest('hex').slice(0, 16);
    assert.match(expectedRelease.version, /^\d+\.\d+\.\d+$/);
    assert.equal(published.version, expectedRelease.version);
    assert.equal(published.catalogueRevision, digest);
    assert.equal(initialized.serverInfo.version, expectedRelease.version);
    const bundle = JSON.parse(readFileSync(new URL('../agents-sdk/package.json', import.meta.url), 'utf8'));
    const lock = JSON.parse(readFileSync(new URL('../agents-sdk/package-lock.json', import.meta.url), 'utf8'));
    assert.equal(bundle.version, expectedRelease.version);
    assert.equal(lock.version, expectedRelease.version);
    assert.equal(lock.packages[''].version, expectedRelease.version);
    for (const [i, [action, startsRemoteWork, startsJob, mutatesRemoteState, remoteWorkWhen]] of cases.entries()) {
        const result = JSON.parse(replies[i].content[0].text);
        assert.equal(result.version, expectedRelease.version);
        assert.equal(result.catalogueRevision, digest);
        assert.equal(result.matches[0].action, action);
        for (const observation of [published.actions[action], result.matches[0]]) {
            assert.equal(observation.startsRemoteWork, startsRemoteWork, action);
            assert.equal(observation.startsJob, startsJob, action);
            assert.equal(observation.mutatesRemoteState, mutatesRemoteState, action);
            assert.deepEqual(observation.remoteWorkWhen, remoteWorkWhen, action);
            assert.equal(observation.usesNetwork, true, action);
        }
    }
    assert.deepEqual(discover('delete the session but leave its artifacts').matches, []);
}));

test('workbench discovery and MCP share policy, Unicode length and remote work metadata', () => fixture(dir => {
    const pilot = operationCatalog()['responses.pilot'];
    assert.equal(pilot.startsRemoteWork, true);
    assert.equal(pilot.startsJob, true);
    assert.equal(discover('responses.pilot').matches[0].startsRemoteWork, pilot.startsRemoteWork);
    assert.equal(discover('responses.pilot').matches[0].startsJob, pilot.startsJob);
    const accepted = ['delete a session without deleting artifacts', 'smaž relaci bez mazání artefaktů',
        'find models ' + 'x'.repeat(500), 'find models ' + '🍎'.repeat(500)];
    const notAccepted = [' ', 'find models ' + '🍎'.repeat(501)];
    const [, listed, ...replies] = mcpReplies(dir, [['tools/list'],
        ...[...accepted, ...notAccepted].map(query => ['tools/call', { name: 'find_action', arguments: { query } }])]);
    const query = listed.tools.find(tool => tool.name === 'find_action').inputSchema.properties.query;
    assert.equal(query.maxLength, 512);
    assert.equal(query.minLength, 1);
    for (const [index, input] of accepted.entries()) {
        const direct = discover(input);
        assert.deepEqual(JSON.parse(replies[index].content[0].text), JSON.parse(JSON.stringify(direct)));
        if (index < 2) {
            assert.deepEqual(direct.matches, []);
            assert.match(direct.guidance, /preservation constraints/);
        }
    }
    for (const [index, input] of notAccepted.entries()) {
        assert.equal(replies[accepted.length + index].isError, true);
        assert.throws(() => discover(input), /nonempty query/);
    }
}));

test('recorded Response counts do not become observed costs or benchmark measurements when inconsistent', () => {
    const usage = { input_tokens: 5, output_tokens: 3, total_tokens: 7 };
    const forecast = { inputTokens: 5, outputTokens: 3 };
    const pricing = { model: 'fixture', mode: 'standard', currency: 'USD', source: 'fixture',
        checkedAt: '2026-11-24', perMillion: { input: 1, output: 1 } };
    const estimate = estimateWork({ model: 'fixture', mode: 'standard', pricing, forecast, usage });
    assert.equal(estimate.observedTokenCostAtGivenRates, null);
    assert.equal(estimate.observedUsageVerification.reason, 'token-total');
    const report = { findings: [] };
    const measured = benchmark({ cases: [{ id: 'A', expected: [] }],
        runs: [{ caseId: 'A', profile: 'fixture', report, usage }] });
    assert.equal(measured.samples[0].usageVerification.reason, 'token-total');
    assert.equal(measured.profiles[0].inputTokens, null);
});

test('MCP paginates equal-time checkpoints while newer files arrive', {skip:pwshTest.skip}, () => fixture(async dir => {
    const stamp = new Date('2025-01-01T00:00:00Z');
    async function add(name, time) {
        const file = path.join(dir, name + '.jsonl');
        await writeFile(file, JSON.stringify({action:'responses.retrieve', phase:'response_received',
            clientRequestId:name, resourceId:'resp_fixture', resourceStatus:'completed'}) + '\n');
        await utimes(file, time, time);
    }
    function page(cursor) {
        const [, result] = mcpReplies(dir, [['tools/call', {name:'list_jobs', arguments:{limit:30, ...(cursor ? {cursor} : {})}}]]);
        return requireJobPage(result,30);
    }
    for (let i=0; i<29; i++) await add('job-' + String(i).padStart(2,'0'), stamp);
    for (const n of [29,30]) {
        const result = page();
        assert.equal(result.jobs.length, n);
        assert.equal(result.hasMore, false);
        assert.equal(result.nextCursor, null);
        await add('job-' + n, stamp);
    }
    const direct = (cursor) => spawnSync('pwsh',['-NoProfile','-NonInteractive','-File',
        path.join(path.dirname(mcpEntry),'openai-jobs.ps1'),'-Directory',dir,'-Page','-Limit','30',
        ...(cursor?['-Cursor',cursor]:[])],{env:mcpTestEnv,encoding:'utf8',timeout:30000,windowsHide:true});
    const before = direct();
    requireProcess(before,'PowerShell initial checkpoint cursor');
    const cursor = JSON.parse(before.stdout).nextCursor;
    assert.ok(cursor);
    const first = page();
    assert.equal(first.jobs.length, 30);
    assert.equal(first.hasMore, true);
    await add('novější', new Date(stamp.getTime()+10000));
    const continued=direct(cursor);
    requireProcess(continued,'PowerShell checkpoint continuation');
    assert.deepEqual(JSON.parse(continued.stdout).jobs.map(j=>path.basename(j.checkpoint)),['job-30.jsonl']);
    const last = page(first.nextCursor);
    assert.deepEqual(last.jobs.map(j=>path.basename(j.checkpoint)), ['job-30.jsonl']);
    assert.equal(last.hasMore, false);
    const [,invalid] = mcpReplies(dir,[['tools/call',{name:'list_jobs',arguments:{
        cursor:Buffer.from('bad contents').toString('base64')
    }}]]);
    assert.equal(invalid.structuredContent?.code,'invalid_tool_input');
    assert.equal(new Set([...first.jobs,...last.jobs].map(j=>j.checkpoint)).size, 31);
    // Keep the boundary name and time identical in a different directory.
    const original=dir+'-original';
    await rename(dir,original);
    try {
        await mkdir(dir);
        await add('job-29',stamp);
        await add('job-30',stamp);
        const stale=direct(cursor);
        assert.notEqual(stale.status,0);
        assert.match(stale.stderr,/Restart pagination for this directory/);
    } finally {
        for(const name of await readdir(dir)) await unlink(path.join(dir,name));
        await rmdir(dir);
        await rename(original,dir);
    }
}));

test('discovery scopes update status and a managed turn before ranking remote actions', () => {
    for (const query of ['show cached update status','zobraz stav aktualizace'])
        assert.equal(discover(query).matches[0]?.action,'update.status');
    assert.equal(discover('inspect an agent turn').matches[0]?.action,'sessions.turns.retrieve');
    assert.equal(discover('show batch status').matches[0]?.action,'batches.retrieve');
});

test('planning respects positive work, narrower queue partitions and sampled peaks', () => {
    const scope = {organization:'org',project:'proj'};
    const capacity = {...scope, model:'fixture',source:'fixture',checkedAt:new Date(Date.now()-10000).toISOString(),
        validUntil:new Date(Date.now()+60000).toISOString(), tpm:200,tpmUsed:0,rpm:0,rpmUsed:0,
        sharedQueueInputTokens:25, sharedQueueUsed:0};
    const run = (forecast,mode='standard') => estimateWork({model:'fixture',mode,scope,capacity:{...capacity,mode},
        forecast:{inputTokens:100,outputTokens:20,...forecast}});
    for (const forecast of [{rpm:0},{rpm:-2},{tpm:0,multiStep:true},{tpm:'1'},{minuteWindows:[]},
        {multiStep:true,minuteWindows:[{modelInputTokens:0,modelOutputTokens:0}],minuteWindowsCoverPeak:true}]) {
        const plan = run(forecast);
        assert.equal(plan.planValidation,'invalid-forecast');
        assert.equal(plan.checks.some(c=>c.fitsEstimate===true),false);
    }
    const peak = {tpm:1,minuteWindows:[{modelInputTokens:183,modelOutputTokens:0}]};
    assert.equal(run(peak).checks[0].fitsEstimate,null);
    assert.equal(run({...peak,minuteWindowsCoverPeak:true}).checks[0].fitsEstimate,true);
    assert.equal(run({tpm:1}).checks[0].need,120);
    assert.equal(run({queuedInputTokens:0},'batch').planValidation,'invalid-forecast');
    assert.equal(run({queuedInputTokens:1},'batch').checks[2].fitsEstimate,false);
    assert.equal(run({queuedInputTokens:1,queueScope:'partition'},'batch').checks[2].fitsEstimate,true);
    assert.throws(()=>estimateWork({model:' ',mode:'standard',forecast:{inputTokens:1,outputTokens:1}}),/Supply model/);
});

test('benchmark rejects impossible IDs and impossible partial token observations', () => {
    const row = {caseId:'a',profile:'first',report:{findings:[]}};
    const grade = (usage,expected=[])=>benchmark({cases:[{id:'a',expected}],runs:[{...row,usage}]});
    for (const id of ['  ','x'.repeat(129),'日本']) assert.throws(()=>grade(null,[id]),/cases\[0\].expected\[0\]/);
    for (const usage of [{input_tokens:4},{output_tokens:4},{input_tokens_details:{cached_tokens:4}},
        {input_tokens:2,output_tokens_details:{reasoning_tokens:2}}]) {
        assert.equal(grade({...usage,total_tokens:3}).samples[0].usageVerification.reason,'token-total');
        assert.equal(grade({...usage,total_tokens:4}).samples[0].usageVerification,undefined);
    }
    assert.equal(grade({cachedInputTokens:1,input_tokens_details:{cached_tokens:2}}).samples[0].usageVerification.reason,
        'token-detail-conflict');
    const run = extra => benchmark({cases:[{id:'a',expected:[]}],runs:[row,{...row,profile:'second'},...extra]});
    assert.equal(run([]).comparable,true);
    assert.equal(run([row]).comparable,false);
});

test('discovery with negation or unsupported subjects cannot authorize an unrelated operation', () => {
    for (const query of ['nechci smazat soubor','nechci zrušit dávku','list projects']) assert.deepEqual(discover(query).matches,[],query);
    for (const [q,action] of [['list results','result.list'],['číst výsledky','result.read'],['smazat soubor','files.delete'],
        ...['skip','snooze','remind'].map(c=>['update.'+c,'update.'+c])]) assert.equal(discover(q).matches[0]?.action,action,q);
});

test('MCP filters count Unicode code points and discover long native names', () => fixture(async dir => {
    const name = '🚀'.repeat(89)+'.txt';
    if (process.platform === 'win32' && path.join(dir,name).length < 255) await writeFile(path.join(dir,name),'body');
    const [,ok,bad] = mcpReplies(dir,[128,129].map(n=>['tools/call',{name:'list_results',arguments:{contains:'🚀'.repeat(n)}}]));
    assert.equal(ok.isError,undefined);
    assert.equal(bad.isError,true);
    if (process.platform === 'win32' && path.join(dir,name).length < 255) {
        const [,list] = mcpReplies(dir,[['tools/call',{name:'list_results',arguments:{contains:'🚀'.repeat(65)}}]]);
        assert.equal(JSON.parse(list.content[0].text).items[0].name,name);
    }
}));

test('recovery enforces resource roles, aliases and times before recommending a command', {skip:pwshTest.skip}, () => fixture(async dir => {
    const common = {action:'responses.retrieve',clientRequestId:'inv1',phase:'response_received',requestedId:'resp_2',resourceId:'resp_2'};
    const batch = {action:'batches.wait',requestedId:'batch_1',resourceId:'batch_1'};
    const model = 'ft:gpt-4.1:org::id';
    const rows = {novel:[{action:'responses.unknown'}],crossRole:[{batchId:'batch_other'}],foreign:[{resourceId:'batch_other'}], files:[{action:'files.retrieve',requestedId:'file_a'}],
        alias:[{operation:'files.retrieve'}], status:[{resourceStatus:'completed',responseStatus:'failed'}],
        changed:[{...batch,outputFileId:'file_a'},{...batch,outputFileId:'file_b'}],
        live:[{...batch,resourceStatus:'in_progress'},{...batch,resourceStatus:'completed',outputFileId:'file_a'}],
        late:[{at:'yesterday'}], leap:[{at:'2026-02-29T13:00:00-03:00'}],
        valid:[{at:'2026-10-25T02:30:00+02:00',requestedModel:model,reportedModel:'other'}]};
    for (const [key,items] of Object.entries(rows)) await writeFile(path.join(dir,key+'.jsonl'),
        items.map(item=>JSON.stringify({...common,...item})).join('\n')+'\n');
    const [,reply] = mcpReplies(dir,[['tools/call',{name:'list_jobs',arguments:{limit:30}}]]);
    const jobs=Object.fromEntries(inventoryJobs(dir,{limit:30},reply).map(job=>[path.parse(job.checkpoint).name,job]));
    for (const key of ['foreign','files','alias','status','changed','crossRole']) {
        assert.match(jobs[key].state,/^conflicting_/,key);
        assert.ok(!jobs[key].next?.action,key);
    }
    assert.ok(!jobs.novel.next.action);
    assert.equal(jobs.live.next.id,'batch_1');
    assert.equal(jobs.valid.requestedModel,model);
    assert.equal(jobs.valid.lastObservation,rows.valid[0].at);
    for (const key of ['late','leap']) {
        assert.equal(jobs[key].lastObservation,undefined);
        assert.equal(jobs[key].observationTime,'invalid');
    }
}));

test('MCP compares credit observations, preserves file spelling and isolates contradictory checkpoints', {skip:pwshTest.skip}, () => fixture(async dir => {
    const file = path.join(dir,'R.txt');
    await writeFile(file,'case witness');
    const status = {action:'responses.retrieve',clientRequestId:'fixture',phase:'response_received',
        resourceId:'resp_fixture',resourceStatus:'completed',responseCompletion:'completed',at:'2026-03-29T03:00:00+02:00'};
    await writeFile(path.join(dir,'contradiction.jsonl'),JSON.stringify(status)+'\n'+
        JSON.stringify({...status,resourceStatus:'in_progress',at:undefined,responseCompletion:undefined})+'\n');
    const panel = {loaded:true,organization:'demo',organizationAfter:'demo',checkedAt:new Date().toISOString(),
        label:'Remaining credit',value:'$12.50',currency:'USD'};
    const credit = organization => ['tools/call',{name:'review_funding',arguments:{workload:'platform',scope:{organization},panel}}];
    const [,balance,unknown,meta,jobs] = mcpReplies(dir,[credit('demo'),credit('another'),
        ['tools/call',{name:'list_results',arguments:{name:'r.txt'}}],
        ['tools/call',{name:'list_jobs',arguments:{limit:5}}]]);
    const parse = row => JSON.parse(row.content[0].text);
    assert.equal(parse(balance).organizationBalance.remaining,12.5);
    assert.equal(parse(unknown).organizationBalance.remaining,null);
    const items = parse(meta).items;
    if (items.length) assert.equal(items[0].name,'R.txt');
    const [job] = inventoryJobs(dir,{limit:5},jobs);
    assert.ok(job, 'Expected one contradictory checkpoint');
    assert.equal(job.state,'conflicting_recovery_evidence');
    assert.equal(job.next.category,'reconcile');
    assert.equal(job.lastObservation,undefined);
    assert.equal(job.responseCompletion,undefined);
    assert.ok(job.conflictFields.includes('remoteStatus'));
    const changes=[{responseCompletion:'in_progress'}, {storeRequested:true,storeObserved:false,storeVerification:'matching'}];
    for (const [i,change] of changes.entries())
        await writeFile(path.join(dir,'mixed'+i+'.jsonl'),JSON.stringify({...status,...change})+'\n');
    const [,mixed]=mcpReplies(dir,[['tools/call',{name:'list_jobs',arguments:{limit:5}}]]);
    const all=inventoryJobs(dir,{limit:5},mixed);
    assert.equal(all.length,3);
    for(const entry of all) assert.equal(entry.state,'conflicting_recovery_evidence');
}));

test('MCP inventory separates invalid Unix bytes and historical Windows times from ordinary results', () => fixture(async dir => {
    const name = 'unicode-\uFFFD.txt';
    const file = path.join(dir,name);
    await writeFile(file,'real');
    const list = args => JSON.parse(mcpReplies(dir,[['tools/call',{name:'list_results',arguments:args}]])[1].content[0].text);
    if (process.platform === 'linux') {
        const invalid = Buffer.concat([Buffer.from(path.join(dir,'unicode-')),Buffer.from([255]),Buffer.from('.txt')]);
        await writeFile(invalid,'invalid');
        try {
            const result = list({});
            assert.equal(result.complete,false);
            assert.equal(result.unreadable,1);
            assert.deepEqual(result.items.map(item => item.name),[name]);
        } finally { await unlink(invalid); }
    }
    if (process.platform === 'win32') {
        // Set the times independently of libuv. These four years can alias in Node stat.
        const years = [1752,1888,2025,2161,...Array(9).fill(2161)];
        const set = spawnSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
            ['-NoProfile','-NonInteractive','-Command',
             '$ErrorActionPreference="Stop";$i=0;foreach($y in '+years.join(',')+'){'+
             '$f="era-$i.txt";[IO.File]::WriteAllText($f,"test");[IO.File]::SetLastWriteTimeUtc($f,[DateTime]::new($y,1,1,0,0,0,[DateTimeKind]::Utc));$i++}'],
            {cwd:dir,windowsHide:true,encoding:'utf8'});
        assert.equal(set.status,0,set.stderr);
        const all = list({contains:'era-',limit:30});
        assert.equal(all.items.length,years.length);
        for (const [i,y] of years.entries())
            assert.equal(all.items.find(x=>x.name==='era-'+i+'.txt').modifiedAt.slice(0,4),String(y));
        assert.equal(list({contains:'era-',modifiedAfter:'2100-01-01T00:00:00Z',limit:30}).items.length,10);
        for (const i of years.keys()) await unlink(path.join(dir,'era-'+i+'.txt'));
    }
    const past = new Date('1969-12-31T23:59:59Z');
    await utimes(file,past,past);
    assert.match(list({name}).items[0].modifiedAt,/^1969-12-31T23:59:59/);
    assert.deepEqual(list({modifiedAfter:'1970-01-01T00:00:00Z'}).items,[]);
}));

test('benchmark repetition counts preserve sparse groups, original ordering and literal keys', () => {
    const ids=['číslo','__proto__','水','constructor','שלום'];
    const cases=ids.map(id=>({id,expected:[]}));
    const runs=Array.from({length:521},(_,i)=>({caseId:ids[i%5], profile:i%5===3?'М':'漢',report:{findings:[]}}));
    const {samples,profiles,comparable}=benchmark({cases,runs});
    assert.equal(comparable,false);
    assert.deepEqual(samples.map(v=>v.caseId),runs.map(v=>v.caseId));
    assert.deepEqual(profiles.map(v=>v.profile),['漢','М']);
    for (const p of profiles) {
        const rows=runs.filter(r=>r.profile===p.profile);
        assert.deepEqual(Object.entries(p.repetitionsByCase),ids.map(id=>[id,rows.filter(r=>r.caseId===id).length]));
        assert.equal(p.coveredCases,new Set(rows.map(r=>r.caseId)).size);
    }
});

test('list_jobs distinguishes an abnormal shell exit, a timeout and a malformed checkpoint page',()=>fixture(async dir=>{
    const cmd=`import cp from 'node:child_process';
    import {promisify} from 'node:util';
    import {syncBuiltinESMExports} from 'node:module';
    const orig=promisify(cp.execFile);
    const fake=()=>{};
    fake[promisify.custom]=async (exe,args,options)=>{
        if (!args.at(-1)?.includes('LEGATUS_MCP_CHECKPOINT_DIR')) return orig(exe,args,options);
        if (!args.at(-1).includes('PSVersionTable')) throw Error('missing version probe');
        const value=JSON.parse(process.env.PROBE_REPLY);
        if (value.code) throw Object.assign(new Error('local-only detail'),value);
        return value;
    };
    cp.execFile=fake;
    syncBuiltinESMExports();
    await import('node:url').then(u=>import(u.pathToFileURL(process.argv[1]).href));`;
    const input=[['initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'probe',version:'1'}}],
        ['tools/call',{name:'list_jobs',arguments:{}}]].map(([method,params],id)=>JSON.stringify({jsonrpc:'2.0',method,params,id})).join('\n')+'\n';
    const canonical=await (await import('node:fs/promises')).realpath(dir);
    const checkpoint=path.join(canonical,'obnova 日本 bez přípony');
    const page=(jobs,nextCursor=null,fields={})=>({stdout:JSON.stringify({jobs,hasMore:nextCursor!=null,nextCursor,...fields})});
    const bound=(name,stamp=9,key='C')=>Buffer.from(stamp+'\n'+key.repeat(64)+'\n'+name).toString('base64');
    const original=bound('B');
    const more=page([],original,{scan:{state:'budget-limited',scannedCandidates:1}});
    let continuation;
    for (const [reply,want,follow=false] of [[{code:75},'powershell_version'],[{code:1},'checkpoint_scan_failed'],
        [{code:'ETIMEDOUT'},'checkpoint_scan_timeout'],[{stdout:'oops'},'checkpoint_scan_invalid'],
        [{stdout:'{"jobs":[],"hasMore":true}'},'checkpoint_scan_invalid'],
        [{stdout:'{"jobs":[],"hasMore":false,"nextCursor":null}'},null],
        [page([{}]),'checkpoint_scan_invalid'],
        [page([{checkpoint},{}]),'checkpoint_scan_invalid'],
        [page([{checkpoint},{checkpoint}]),'checkpoint_scan_invalid'],
        [page([{checkpoint:canonical}]),'checkpoint_scan_invalid'],
        [page([{checkpoint:path.join(canonical,'..','other.jsonl')}]),'checkpoint_scan_invalid'],
        [page([{checkpoint:checkpoint+'\0tail'}]),'checkpoint_scan_invalid'],
        [page([{checkpoint:4}]),'checkpoint_scan_invalid'],
        [page([{checkpoint}],null,{error:{message:'conflict'}}),'checkpoint_scan_invalid'],
        [page([],null,{isError:true}),'checkpoint_scan_invalid'],
        [page([],null,{scan:{state:'budget-limited',scannedCandidates:1}}),'checkpoint_scan_invalid'],
        [page([],Buffer.from('1\nold').toString('base64')),'checkpoint_scan_invalid'],
        [page([],bound('')),'checkpoint_scan_invalid'],
        [page([],bound('B'.repeat(1440))),'checkpoint_scan_invalid'],
        [page([{checkpoint}]),null],
        [more,null],
        [more,'checkpoint_scan_invalid',true],
        [page([],bound('A')),'checkpoint_scan_invalid',true],
        [page([],bound('C',10)),'checkpoint_scan_invalid',true],
        [page([],bound('C',9,'D')),'checkpoint_scan_invalid',true],
        [page([],bound('C')),null,true],
        [page([],bound('A',8)),null,true],
        [page([{checkpoint}]),null,true]]) {
        if(follow)assert.ok(continuation?.endsWith('.'+original));
        const p=spawnSync(process.execPath,['--input-type=module','-e',cmd,mcpEntry,dir,dir],{
            input:follow?input.replace('"arguments":{}','"arguments":'+JSON.stringify({cursor:continuation})):input,
            env:{...mcpTestEnv,PROBE_REPLY:JSON.stringify(reply)},windowsHide:true,encoding:'utf8',timeout:20000
        });
        requireProcess(p,'MCP list_jobs subprocess');
        const rpc=JSON.parse(p.stdout.trim().split('\n').at(-1));
        assert.equal(rpc.id,1);
        assert.ifError(rpc.error);
        const row=rpc.result;
        assert.equal(Boolean(row.isError),Boolean(want),p.stdout);
        if(want)assert.equal(row.structuredContent.code,want,p.stdout);
        else {
            const got=requireJobPage(row,10),expected=JSON.parse(reply.stdout);
            assert.deepEqual(got.jobs,expected.jobs);
            assert.equal(got.hasMore,expected.hasMore);
            if(got.hasMore)assert.ok(got.nextCursor.endsWith('.'+expected.nextCursor));
            if(reply===more)continuation=got.nextCursor;
        }
        assert.doesNotMatch(p.stdout,/local-only detail/);
    }
}));

test('The planner exposes the same local-only evidence through the library, executable and MCP',()=>fixture(async dir=>{
    const {planWork}=await import('../openai-work-plan.mjs');
    const plan={action:'responses.create',request:{model:'gpt-6.3-astra',input:'test ě🦉',max_output_tokens:140,service_tier:'default'},
        scope:{organization:'org-1',project:'proj_example'},forecast:{inputTokens:50,outputTokens:20},freeOnly:true};
    const filename=path.join(dir,'plán 🦉.json');
    await writeFile(filename,JSON.stringify(plan,null,2).replaceAll('\n','\r\n'));
    const direct=await planWork(plan);
    const child=spawnSync(process.execPath,[fileURLToPath(new URL('../openai-workbench.mjs',import.meta.url)),'work.plan',filename],
        {env:mcpTestEnv,encoding:'utf8',timeout:15000});
    assert.equal(child.status,0,child.stderr);
    const [,reply,bad]=mcpReplies(dir,[plan,{...plan,requestPath:'other.json'}].map(args=>
        ['tools/call',{name:'plan_work',arguments:args}]));
    assert.equal(bad.isError,true);
    assert.equal(direct.state,'blocked');assert.equal(direct.dispatch,false);
    assert.equal(discover('plan_work',1,{readOnly:true}).matches[0]?.action,'work.plan');
    for(const result of [JSON.parse(child.stdout),JSON.parse(reply.content[0].text)]){
        assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
        assert.deepEqual({...result,checkedAt:null},{...JSON.parse(JSON.stringify(direct)),checkedAt:null});
    }
}));

test('Result timestamps distinguish unavailable native evidence from an empty page',()=>fixture(async dir=>{
    const name='Čas ⏳.txt';
    await writeFile(path.join(dir,name),'unchanged');
    const cmd=`import cp from 'node:child_process';
    import {promisify} from 'node:util';
    import {syncBuiltinESMExports} from 'node:module';
    import {PassThrough} from 'node:stream';
    const orig=promisify(cp.execFile);
    const fake=()=>{};
    fake[promisify.custom]=(exe,args,options)=>{
        if (!args.at(-1)?.includes('LastWriteTimeUtc.Ticks')) return orig(exe,args,options);
        const value=JSON.parse(process.env.PROBE_REPLY);
        if (options.timeout!==30000) throw Error('Wrong time budget');
        const result=value.code ? Promise.reject(Object.assign(Error('local-only detail'),value)):Promise.resolve(value);
        result.child={stdin:new PassThrough()};
        return result;
    };
    cp.execFile=fake;
    syncBuiltinESMExports();
    await import('node:url').then(u=>import(u.pathToFileURL(process.argv[1]).href));`;
    const input=[['initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'probe',version:'1'}}],
        ['tools/call',{name:'list_results',arguments:{}}]].map(([method,params],id)=>JSON.stringify({jsonrpc:'2.0',method,params,id})).join('\n')+'\n';
    for (const [value,code] of [[{code:'ETIMEDOUT'},'timestamp_timeout'],[{code:'ENOENT'},'timestamp_unverified'],
        [{stdout:'bad tick'},'timestamp_unverified'],[{stdout:'123\n456'},'timestamp_unverified'],
        [{stdout:'638359424780000000'},null]]) {
        const run=spawnSync(process.execPath,['--input-type=module','-e',cmd,mcpEntry,dir,dir],{input,
            timeout:15000,windowsHide:true,encoding:'utf8',env:{...mcpTestEnv,PROBE_REPLY:JSON.stringify(value)}});
        assert.ifError(run.error);
        assert.equal(run.status,0,run.stderr);
        assert.doesNotMatch(run.stdout,/local-only detail/);
        const result=JSON.parse(run.stdout.trim().split('\n').at(-1)).result;
        if(process.platform==='win32' && code){
            assert.equal(result.isError,true);
            assert.equal(result.structuredContent.code,code);
            assert.equal(JSON.parse(result.content[0].text).code,code);
        } else {
            assert.equal(result.isError,undefined);
            const page=JSON.parse(result.content[0].text);
            assert.deepEqual(page.items.map(row=>row.name),[name]);
            assert.equal(page.complete,true);
            assert.equal(page.unreadable,0);
            if(process.platform==='win32')assert.ok(JSON.stringify(page).includes('2023-11-18T22:14:38.000000000Z'));
        }
    }
}));

test('Minimal work plans and field errors agree at CLI and MCP boundaries',()=>fixture(async dir=>{
    const args={action:'responses.create',scope:{organization:'org-1',project:'proj_example'},
        request:{model:'gpt-6-luna',input:[{role:'user',content:'Soukromá zkouška 🦉'}],max_output_tokens:128,store:false}};
    const filename=path.join(dir,'plán bez odhadu 🦉.json');
    const cli=async value=>{
        await writeFile(filename,JSON.stringify(value,null,2).replaceAll('\n','\r\n'));
        return spawnSync(process.execPath,[fileURLToPath(new URL('../openai-workbench.mjs',import.meta.url)),'work.plan',filename],
            {env:mcpTestEnv,encoding:'utf8',timeout:15000});
    };
    const bad=[[{scope:{}},'scope.organization'],[{forecast:null},'forecast'],
        [{forecast:{inputTokens:'private value',outputTokens:1}},'forecast.inputTokens'],
        [{forecast:{inputTokens:9}},'forecast.outputTokens'],
        [{forecast:{inputTokens:9,outputTokens:0,singleRequest:true,single_request:false}},'forecast.single_request'],
        [{forecast:{inputTokens:9,outputTokens:0,multi_step:'private value'}},'forecast.multi_step']];
    const [,tools,reply,...errors]=mcpReplies(dir,[['tools/list',{}],...[args,...bad.map(([patch])=>({...args,...patch}))].map(value=>
        ['tools/call',{name:'plan_work',arguments:value}])]);
    const schema=tools.tools.find(t=>t.name==='plan_work').inputSchema;
    assert.deepEqual(schema.required,['action','request','scope']);
    assert.deepEqual(schema.properties.scope.required,['organization','project']);
    const forecast=schema.properties.forecast;
    assert.deepEqual(forecast.required,['inputTokens','outputTokens']);
    for(const [key,value] of [['singleRequest',true],['single_request',true],['multiStep',false],['multi_step',false]]){
        assert.equal(forecast.properties[key]?.type,'boolean',key);
        assert.deepEqual(forecast.properties[key].enum,[value],key);
    }
    for(const [key,min] of [['inputTokens',1],['outputTokens',0]]){
        assert.equal(forecast.properties[key].type,'integer');
        assert.equal(forecast.properties[key].minimum,min);
        assert.equal(forecast.properties[key].maximum,Number.MAX_SAFE_INTEGER);
    }
    assert.ok(!reply.isError);
    const child=await cli(args);
    assert.equal(child.status,0,child.stderr);
    const actual=JSON.parse(child.stdout);
    assert.equal(actual.state,'review');
    assert.equal(actual.dispatch,false);
    assert.ok(actual.unresolved.includes('token-forecast'));
    assert.deepEqual({...JSON.parse(reply.content[0].text),checkedAt:null},{...actual,checkedAt:null});
    for(const [i,[patch,field]] of bad.entries()){
        const result=await cli({...args,...patch}),error=errors[i];
        assert.equal(result.status,1);
        assert.equal(error.isError,true);
        assert.equal(error.structuredContent.code,'invalid_tool_input');
        assert.ok(error.structuredContent.message.includes(field),field);
        assert.ok(result.stderr.includes(error.structuredContent.message),result.stderr);
        assert.doesNotMatch(JSON.stringify(error)+result.stderr+result.stdout,/private value|Soukromá/);
    }
}));
