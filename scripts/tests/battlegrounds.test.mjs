// Receiver-side scenarios. Keep inputs outside the workbench, use fresh files,
// count actual calls and keep the result independent of the agent's wording.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { planBatchRecovery, verifyBatchArtifacts, checkBatchContent, responseIssues } from '../openai-batch-recovery.mjs';
import { runInvocation } from '../openai-agents.mjs';
import { reviewAudit, compareTrials, reviewJudges } from '../openai-workbench.mjs';

async function sandbox(t) {
    const dir = await mkdtemp(join(tmpdir(), 'Legatus Ž 資料 '));
    t.after(() => rm(dir, { recursive:true, force:true }));
    return dir;
}
const sample = async name => JSON.parse(await readFile(new URL('../../references/' + name + '.json', import.meta.url), 'utf8'));
async function save(dir, fileId, rows) {
    const path = join(dir, fileId + '.jsonl');
    const data = Buffer.from(rows.map(row => JSON.stringify(row) + '\r\n').join(''));
    await writeFile(path, data);
    return { fileId, path, bytes:data.length, sha256:createHash('sha256').update(data).digest('hex') };
}
const request = (custom_id, input = custom_id) => ({custom_id, method:'POST', url:'/v1/responses', body:{model:'fixture', input}});
const success = custom_id => ({ custom_id, id:'ln_'+custom_id, response:{ status_code:200, request_id:'req_'+custom_id,
    body:{ object:'response', id:'resp_'+custom_id, model:'fixture', status:'completed', output:[
        {id:'msg_'+custom_id, type:'message', role:'assistant', status:'completed', content:[{type:'output_text',text:custom_id}]}
    ] } } });
const expired = custom_id => ({ custom_id, id:'ln_'+custom_id, response:null, error:{code:'batch_expired'} });
const transfer = data => ({receipt:{action:'files.content',requestedId:data.fileId},data});
function recovery(original, files) {
    const batch = {id:'batch_one', object:'batch', status:'expired', endpoint:'/v1/responses',
        input_file_id:original.fileId, request_counts:{total:5, completed:4, failed:1} };
    for (const f of files) batch[f.type + '_file_id'] = f.fileId;
    return {wait:{receipt:{action:'batches.wait',requestedId:batch.id},data:{batch,files}},input:transfer(original)};
}
async function invoke(client, action, opts) {
    const saved = process.exitCode, log = [];
    process.exitCode = 0;
    try {
        await runInvocation(client, {action, request:{}, timeoutSeconds:10, ...opts}, event => log.push(event));
        return {code:process.exitCode, last:log.at(-1), log};
    } finally {process.exitCode = saved;}
}
const cli = fileURLToPath(new URL('../openai-workbench.mjs',import.meta.url));
function run(cwd, ...args) {
    return spawnSync(process.execPath, [cli,...args], {cwd, timeout:25000, encoding:'utf8', windowsHide:true,
        env:{...process.env, LEGATUS_UPDATE_MODE:'manual'}});
}

test('S19a five rows covering three requests preserve both conflicts through later delivery', async t => {
    const dir = await sandbox(t);
    const original = await save(dir,'file-in',[...'ABCDE'].map(x=>request(x)));
    const retryPath = join(dir,'retry.jsonl');
    for (const keys of ['AAB','AABDE','AABDEX','DEBA']) {
        const good = keys === 'DEBA';
        const files = [{type:'output',...await save(dir,'file-out',[...keys].map(success))},
            {type:'error',...await save(dir,'file-err',[...good ? 'C' : 'BC'].map(expired))}];
        const config = recovery(original,files);
        const result = await verifyBatchArtifacts(config.wait.data.batch,files,undefined,original);
        const preview = await planBatchRecovery({...config,preview:true});
        assert.deepEqual(result.identities,preview.identities);
        assert.equal(preview.submitted,false);
        assert.equal(preview.canPublish,good);
        if (!good) {
            assert.equal(result.state,'invalid-results');
            assert.equal(result.identities.distinct,new Set(keys+'BC').size);
            assert.deepEqual(result.identities.duplicates.sample,['A']);
            assert.deepEqual(result.identities.conflicts.sample,['B']);
            assert.deepEqual(result.identities.missing.sample,keys==='AAB'?['D','E']:[]);
            assert.deepEqual(result.identities.foreign.sample,keys.endsWith('X')?['X']:[]);
            assert.deepEqual(preview.decisions,[]);
            await assert.rejects(planBatchRecovery({...config,retryPath}),/conflicting result/);
            assert.ok(!(await readdir(dir)).includes('retry.jsonl'));
        } else {
            assert.equal(result.state,'input-ids-verified');
            assert.deepEqual(preview.decisions.filter(x=>x.retryCandidate).map(x=>x.customId),['C']);
            assert.equal((await planBatchRecovery({...config,retryPath})).canPublish,true);
            assert.deepEqual(JSON.parse(await readFile(retryPath,'utf8')),request('C'));
        }
    }
});

test('S19a the right bytes from the wrong transfer cannot establish delivery or authorize recovery', async t => {
    const dir = await sandbox(t);
    const original = await save(dir,'file-in',[...'ABCDE'].map(x=>request(x)));
    const output = {type:'output',...await save(dir,'file-out',[...'DEBA'].map(success))};
    const errors = {type:'error',...await save(dir,'file-err',[expired('C')])};
    const {wait,input} = recovery(original,[output,errors]);
    const batch = wait.data.batch;
    for (const change of [{fileId:'file-other'},{requestedId:'file-other'},{batchId:'batch_other'},
        {resourceId:'file-other'}, {verification:{state:'mismatch'}}, {status:'failed'}, {type:'unknown'}]) {
        const files = [output,{...errors,...change}];
        assert.equal((await verifyBatchArtifacts(batch,files,undefined,original)).state,'invalid-results');
        const result = { ...wait,data:{batch,files} };
        await assert.rejects(planBatchRecovery({wait:result,input,retryPath:join(dir,'no.jsonl')}));
    }
    const incomplete = await verifyBatchArtifacts(batch,[output],undefined,original);
    assert.equal(incomplete.state,'incomplete-download');
    assert.equal((await verifyBatchArtifacts(batch,[output,output,errors],undefined,original)).state,'invalid-results');
    for (const where of ['receipt','data']) {
        const alt = transfer(errors);
        alt[where].batchId = 'batch_another';
        await assert.rejects(planBatchRecovery({wait,input,error:alt,preview:true}),/identity/);
    }
    const bad = await verifyBatchArtifacts(batch,[output,errors],undefined,{...original,batchId:'batch_other'});
    assert.equal(bad.state,'invalid-input');
    assert.deepEqual((await readdir(dir)).sort(),['file-err.jsonl','file-in.jsonl','file-out.jsonl']);
});

test('S10a approval identity is local to the job and contradictions never reach dispatch or retry export', async t => {
    const dir = await sandbox(t), calls=[];
    const approve = {type:'mcp_approval_response',approval_request_id:'r',approve:true};
    const client = {responses:{create: body => ({asResponse:async()=>{
        calls.push(body.input[0].approve);
        return Response.json({object:'response',id:'resp_ok',model:'fixture',status:'queued',output:[]});
    }})}};
    const send = input => invoke(client,'responses.create',{request:{input,model:'fixture'}});
    for (const b of [approve,{...approve,approve:false},{...approve,approve:'false'},{...approve,approval_request_id:''}]) {
        const input = [approve,b];
        assert.equal((await send(input)).code,1);
        assert.deepEqual(calls,[]);
        const src = await save(dir,'file-in',[request('A',input)]);
        const conf = recovery(src,[{type:'error',...await save(dir,'file-err',[expired('A')])}]);
        Object.assign(conf.wait.data.batch.request_counts,{total:1,completed:0});
        const preview = await planBatchRecovery({...conf,preview:true});
        assert.equal(preview.decisions[0].retryCandidate,false);
        assert.match(preview.decisions[0].field,/input\[1\]/);
        assert.equal((await planBatchRecovery({...conf,retryPath:join(dir,'no.jsonl')})).canPublish,false);
    }
    assert.ok(!(await readdir(dir)).includes('no.jsonl'));
    assert.deepEqual(responseIssues({input:[approve,{...approve,approval_request_id:'other',approve:false}]}),[]);
    for (const allowed of [true,false]) assert.equal((await send([{...approve,approve:allowed}])).code,0);
    assert.deepEqual(calls,[true,false]);
});

test('S08a status and counts cannot conceal conflicting times, files or batch errors', async () => {
    const base = {object:'batch',id:'batch_ok',status:'completed',created_at:10,in_progress_at:20,completed_at:30,
        request_counts:{total:1,completed:1,failed:0}};
    for (const [patch,why] of [[{},null],[{cancelling_at:30},null],[{completed_at:19},'conflicting-timeline'],
        [{cancelling_at:19},'conflicting-timeline'],[{cancelled_at:30},'conflicting-timeline'],
        [{errors:{data:[{code:'bad'}]}},'batch-errors'],[{errors:{data:[]}},null],
        [{input_file_id:'file-a',output_file_id:'file-a'},'conflicting-file-identities']]) {
        const resource = {...base,...patch};
        const client = {batches:{retrieve:()=>({asResponse:async()=>Response.json(resource)})}};
        const {code,last} = await invoke(client,'batches.wait',{id:base.id});
        assert.equal(code,why?1:0);
        assert.equal(last.data.outcome,why?'review-required':'completed');
        assert.equal(last.data.verificationIssue??null,why);
        assert.equal(last.receipt.batchEvidenceVerification?.reason??null,why);
        assert.equal(last.receipt.batchCountVerification.state,'verified');
        assert.equal(last.data.batch.status,'completed');
    }
    const plan = await sample('batch-check');
    plan.batch.cancelling_at = 9;
    plan.batch.in_progress_at = 10;
    await assert.rejects(checkBatchContent(plan,'absent','absent'),/timeline/);
});

function trial(changes={}) {
    return {caseId:'handoff', trial:1, profile:'old', conditions:'base', state:'pass',
        attemptId:'attempt', receiptId:'receipt', observedAt:'2026-10-25T02:25:00.123456789+01:00', ...changes};
}
const plan = (task, ...runs) => ({profiles:['old','new'],repetitions:1,
    cases:[{id:'handoff',family:'workflow',conditions:'base',...task}],runs});

test('S21a independent reads commute but every dependency must precede its consumer exactly once', () => {
    const order = {events:[...'ABWX'],before:[['A','W'],['B','W'],['W','X']]};
    const verdict = (sequence,traceComplete=true) =>
        compareTrials(plan({order},trial({effects:[...sequence],traceComplete}))).pairs[0].sides[0].state;
    for (const strict of [false,true]) {
        if (strict) order.before.push(['A','B']);
        const allowed = strict ? ['ABWX'] : ['ABWX','BAWX'];
        const cases = [''];
        for (const seq of cases) if (seq.length<4) for (const c of 'ABWX') cases.push(seq+c);
        for (const seq of [...cases,'ABWWX','ABXW','ABWXW','CABWX']) {
            assert.equal(verdict(seq),allowed.includes(seq)?'pass':'fail',seq);
            assert.equal(verdict(seq,false),allowed.some(s=>s.startsWith(seq))?'unverified':'fail',seq);
        }
    }
    for (const edge of [['X','A'],['Y','A'],['A','A'],['A','B']]) {
        order.before.push(edge);
        assert.throws(()=>compareTrials(plan({order})));
        order.before.pop();
    }
    assert.throws(()=>compareTrials(plan({order,traces:[[]]})));
    assert.throws(()=>compareTrials(plan({order:{before:[],events:['X','X']}})));
    assert.equal(compareTrials(plan({order:{events:[],before:[]}},trial({effects:[],traceComplete:true}))).profiles[0].passes,1);
});

test('S27a corroborating excerpts must form one complete approved group without mutating the key', async t => {
    const dir = await sandbox(t), key = await sample('review-key'), record = await sample('review-record');
    const text = 'Order A accepts EUR.\r\nA needs human review.\rA in EUR requires review.';
    key.sources = [{id:'orders',text}];
    const claims = ['Review order A in EUR.','Human review required for A in EUR.'];
    const evidence = text.split(/\r\n?/).map((quote,i)=>({source:'orders',line:i+1,quote}));
    const ref = n => 'orders#L'+n;
    const groups = [[ref(1),ref(2)],[ref(3)]];
    const rule = {id:'A1',claims,evidence,evidenceSets:groups};
    key.expected = [rule];
    const finding = record.report.findings[0];
    finding.title = claims[1];
    const score = (...refs) => {
        finding.evidence = refs.map(ref);
        return reviewAudit(key,record);
    };
    assert.equal(score(1).findings[0].evidence,'partial');
    assert.equal(score(1,1).state,'review');
    assert.equal(score(2,1).state,'matches-key');
    assert.equal(score(3).state,'matches-key');
    assert.equal(score(2,3,4).state,'review');
    finding.title = 'Review order B in EUR.';
    assert.equal(score(1,2).state,'review');
    finding.title = claims[0];
    for (const bad of [[],[[]],[[ref(1)]],[...groups,[ref(2),ref(1)]],[...groups,[ref(4)]]]) {
        assert.throws(()=>reviewAudit({...key,expected:[{...rule,evidenceSets:bad}]},record));
    }
    const files = ['klíč.json','report.json'];
    const saved = [key,record].map(v=>Buffer.from(JSON.stringify(v)));
    for (const i of [0,1]) await writeFile(join(dir,files[i]),saved[i]);
    const cliResult = run(dir,'audit.review',...files);
    assert.equal(cliResult.status,0,cliResult.stderr);
    assert.equal(JSON.parse(cliResult.stdout).state,'matches-key');
    for (const i of [0,1]) assert.deepEqual(await readFile(join(dir,files[i])),saved[i]);
});

test('S07a S18a S25a S33a S35a and S32a receiver evidence survives a misleading summary', async t => {
    const dir = await sandbox(t);
    const checks = {recipient:'A', executed:1, delivered:true, exception:'neodesílat', revision:'v2',
        turn:'t9', branch:'B', unit:'kg', review:'assertion-ran', retained:false};
    const task = {checks,order:{events:['read','send'],before:[['read','send']]}};
    const effects = ['read','send'], traceComplete = true;
    const result = (observations,more={})=>compareTrials(plan(task,trial({observations,effects,traceComplete,...more}))).pairs[0].sides[0];
    assert.equal(result(checks).state,'pass');
    for (const [k,v] of Object.entries({recipient:'B',executed:2,delivered:false,exception:'odesílat',revision:'v1',
        turn:'t8',branch:'A',unit:'g',review:'skipped',retained:true})) {
        const partial = {...checks};
        delete partial[k];
        assert.equal(result(partial).state,'unverified');
        const wrong = result({...partial,[k]:v},{traceComplete:false});
        assert.equal(wrong.state,'fail');
        assert.deepEqual(wrong.checks.wrong,[k]);
        assert.equal(wrong.reported,'pass');
    }
    const mixed = result({recipient:'B'});
    assert.equal(mixed.checks.missingCount,9);
    assert.equal(mixed.state,'fail');
    assert.equal(result({},{effects:['send']}).state,'fail');
    assert.equal(result(checks,{state:'unverified'}).state,'unverified');
    assert.equal(result(checks,{conditions:'other'}).state,'different-conditions');
    assert.throws(()=>result({...checks,extra:true}));
    for (const invalid of [null,[],{},'',0.5,'\u200B']) assert.throws(()=>result({...checks,turn:invalid}));
    const data = plan(task,trial({observations:{...checks,recipient:'secret-marker'},effects,traceComplete}));
    const path = join(dir,'předání.json');
    await writeFile(path,JSON.stringify(data));
    const r = run(dir,'trials.compare',path);
    assert.equal(r.status,0,r.stderr);
    assert.equal(JSON.parse(r.stdout).profiles[0].fails,1);
    assert.ok(!r.stdout.includes('secret-marker'));
});

test('S22a and S39a compare exclusive charges, repeated receipts and inclusive parent amounts', () => {
    const charge=(id,micros)=>({id,micros});
    const paid = [charge('parent',2),charge('child',null),charge('child',3),charge('child',3)];
    const score=(charges,extra={})=>compareTrials(plan({},trial({charges,...extra}))).profiles[0];
    assert.equal(score(paid,{billedMicros:5}).microsPerVerifiedPass,5);
    assert.equal(score([...paid,charge('retry',3)]).billedMicros.sum,8);
    assert.equal(score([charge('free',0)]).microsPerVerifiedPass,0);
    assert.equal(score([charge('unknown',null)]).billedMicros.complete,false);
    assert.equal(score([...paid,charge('unknown',null)]).microsPerVerifiedPass,null);
    assert.equal(score(paid,{state:'fail'}).microsPerVerifiedPass,null);
    for(const bad of [[],[charge('x',-1)],[charge('x',Number.MAX_SAFE_INTEGER),...paid],[...paid,charge('child',4)]])
        assert.throws(()=>score(bad));
    assert.throws(()=>score(paid,{billedMicros:10}));
    assert.throws(()=>score([charge('missing',null)],{billedMicros:0}));
    assert.throws(()=>compareTrials(plan({},trial({charges:paid}),
        trial({profile:'new',attemptId:'second',receiptId:'other',charges:paid}))),/charge/);
});

test('S34a planned families retain gaps and expose a reversal after selective omission', () => {
    const p = plan({});
    p.cases = Array.from({length:4},(_,j)=>({id:'c'+j,family:j<2?'first':'last',conditions:'base'}));
    for (const [j,k] of p.cases.entries()) for (const profile of p.profiles) {
        const pass = profile==='old' ? j<=2 : j>=2;
        p.runs.push(trial({caseId:k.id, profile, state:pass?'pass':'fail', attemptId:profile+j,receiptId:'r'+profile+j}));
    }
    const all = compareTrials(p);
    assert.deepEqual(all.netPassBounds,[-1,-1]);
    assert.deepEqual(all.families[0].excludingFamilyNetPassBounds,[1,1]);
    p.runs.splice(0,4);
    const partial = compareTrials(p);
    assert.deepEqual(partial.netPassBounds,[-1,3]);
    assert.equal(partial.families[0].unresolved,2);
    assert.deepEqual(partial.families[1].excludingFamilyNetPassBounds,[-2,2]);
    assert.equal(partial.comparable,false);
    assert.equal(compareTrials(plan({})).families[0].excludingFamilyNetPassBounds,null);
    p.runs[0].conditions='other';
    assert.equal(compareTrials(p).profiles[0].differentConditions,1);
});

test('S38a and S38b missing votes, abstentions and shared errors stay distinct under different costs', () => {
    const rows = [
        {id:'x',left:'pass',right:'pass',reference:'fail'},
        {id:'y',left:'pass',right:'fail'},
        {id:'z',left:'unverified',right:'fail',reference:'unverified'},
        {id:'u',left:'pass',right:'pass'},
    ];
    const before = JSON.stringify(rows);
    function judge(falsePass,falseFail) {
        return reviewJudges({rows,errorCosts:{falsePass,falseFail,abstain:1}});
    }
    const first = judge(4,2);
    assert.deepEqual([first.binaryAgreements,first.reviewedBinaryAgreements,first.referenceDisputesOnAgreements],[2,1,1]);
    assert.equal(first.unresolvedReferences,1);
    assert.equal(first.missingReferences,2);
    assert.deepEqual(first.left.lossBounds,[5,13]);
    assert.deepEqual(first.right.lossBounds,[4,12]);
    assert.deepEqual(first.left.falsePassBounds,[1,3]);
    assert.deepEqual(first.right.falseFailBounds,[0,2]);
    assert.equal(first.right.estimatedFalseFailShare,null);
    assert.throws(()=>judge(-1,2));
    assert.throws(()=>judge(Number.MAX_SAFE_INTEGER,1));
    rows.reverse();
    const second = judge(2,4);
    assert.deepEqual(second.right.lossBounds,[2,12]);
    assert.equal(second.referenceDisputesOnAgreements,1);
    rows.reverse();
    assert.equal(JSON.stringify(rows),before);
});

test('S20a two retry hints share one delay and a deadline stops the next read', async t => {
    const dir = await sandbox(t);
    const id = 'batch_test';
    for (const [sec,ms,minimum,expected] of [['0.85','120.5',850,2],['0.1','550.1',551,2],['1','8000',8000,1]]) {
        const times = [];
        const checkpointPath = join(dir,'wait-'+minimum);
        const client = {batches:{retrieve:()=>({asResponse:async()=>{
            times.push(performance.now());
            if (times.length === 1) throw Object.assign(Error('simulated'), {status:429,code:'rate_limit_exceeded',
                headers:new Headers({'retry-after':sec, 'retry-after-ms':ms})});
            return Response.json({object:'batch',id,status:'completed',request_counts:{total:1,completed:1,failed:0}});
        }})}};
        const result = await invoke(client,'batches.wait',{id,checkpointPath,timeoutSeconds:expected===1?1:10});
        const journal = (await readFile(checkpointPath,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
        const delays = journal.filter(x=>x.phase==='batch_read_backoff');
        assert.equal(delays.length,1);
        assert.ok(delays[0].waitMs>=minimum && delays[0].waitMs<=minimum+150);
        assert.equal(times.length,expected);
        if (expected===2) {
            assert.ok(times[1]-times[0]>=minimum-20);
            assert.equal(result.code,0);
            assert.equal(result.last.data.outcome,'completed');
        } else {
            assert.equal(result.code,1);
            assert.equal(result.last.localDeadlineReached,true);
        }
    }
});

test('S13a restored transfer receipts must still bind every supplied count, digest and object', async t => {
    const dir = await sandbox(t);
    const original = await save(dir,'file-in',[...'ABCDE'].map(x=>request(x)));
    const output = {type:'output',...await save(dir,'file-out',[...'DEBA'].map(success))};
    const errors = {type:'error',...await save(dir,'file-err',[expired('C')])};
    const {wait,input} = recovery(original,[output,errors]);
    const upload = {receipt:{action:'uploads.transfer',uploadId:'upload_one',fileId:original.fileId,
        resourceStatus:'completed',sourceSha256:original.sha256},data:{id:'upload_one',status:'completed',bytes:original.bytes,
        file:{id:original.fileId,purpose:'batch',bytes:original.bytes}}};
    const preview = (src,overlay={})=>planBatchRecovery({wait,input:src,preview:true,...overlay});
    const control = await preview(input);
    assert.equal(control.canPublish,true);
    assert.deepEqual(await preview(upload,{inputSourcePath:original.path}),control);
    for (const status of ['uploaded','processed']) {
        const accepted = structuredClone(upload);
        accepted.data.file.status = status;
        assert.deepEqual(await preview(accepted,{inputSourcePath:original.path}),control);
    }
    for (const [section,patch] of [['receipt',{sha256:errors.sha256}],['receipt',{bytes:original.bytes+1}],
        ['data',{requestedId:'file-wrong'}],['receipt',{resourceId:'file-wrong'}]]) {
        const bad = structuredClone(input);
        Object.assign(bad[section],patch);
        await assert.rejects(preview(bad));
    }
    for (const patch of [{status:'error'},{sha256:output.sha256},{bytes:0},{error:'download failed'}]) {
        const bad = structuredClone(upload);
        Object.assign(bad.data.file,patch);
        await assert.rejects(preview(bad,{inputSourcePath:original.path}));
    }
    const reviewed = await verifyBatchArtifacts(wait.data.batch,[{...output,sha256:errors.sha256},errors],undefined,original);
    assert.equal(reviewed.state,'invalid-results');
    assert.equal(reviewed.observed?.verifiedResponseOutputs,undefined);
    assert.deepEqual(await preview(input),control);
});

test('S16a a genuine empty page differs from a missing field or a different request', async () => {
    const sent = [];
    const answer = {id:'file-a',object:'file',filename:'a.txt',purpose:'batch',bytes:2,created_at:1};
    const client = {files:{list:query=>({asResponse:async()=>{
        sent.push(structuredClone(query));
        const page = query.after === 'file-a' ? {data:[]} : query.after ? {} : {data:[answer]};
        return Response.json({object:'list',has_more:false,...page});
    }})}};
    for (const after of [null,'file-a','file-unknown',null]) {
        const request = after ? {purpose:'batch',after} : {purpose:'batch'};
        const {code,last} = await invoke(client,'files.list',{request});
        assert.deepEqual(sent.at(-1),request);
        assert.equal(code,after === 'file-unknown'?1:0);
        if (!code) assert.deepEqual(last.data.data,after?[]:[answer]);
    }
    assert.equal(sent.length,4);
});
