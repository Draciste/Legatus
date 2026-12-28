import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { benchmark, compactCatalog, discover, estimateWork } from '../openai-workbench.mjs';
import { fundingReview } from '../openai-funding.mjs';
import { responseOutputIssue, responseOutputKinds, trackResponseContent } from '../openai-stream-integrity.mjs';
import { transcriptMatches, buildClient, runInvocation } from '../openai-agents.mjs';
import { planBatchRecovery } from '../openai-batch-recovery.mjs';

test('discovery preserves the exact child and the allowed read in mixed clauses', async t => {
    const catalog=compactCatalog();
    let checked=0;
    for (const {action} of catalog) {
        for (const prefix of ['prosím','please','akce','action']) {
            const query = prefix+' '+action;
            assert.deepEqual(discover(query).matches.map(m => m.action),[action],query);
        }
        for (const prefix of ['nepřeji si','neprováděj','do not','never','nikdy','není povoleno']) {
            const query = prefix+' '+action;
            assert.deepEqual(discover(query).matches,[],query);
            checked++;
        }
    }
    for (const q of ['only explain delete file','how can I delete file?','what happens if I delete file?']) {
        assert.deepEqual(discover(q).matches,[],q);
        assert.match(discover(q).guidance,/information/);
    }
    for (const limit of [1,5,12]) {
        const ids = q => discover(q,limit).matches.map(m => m.action);
        for (const op of ['vaults.credentials.delete','conversations.items.delete','sessions.artifacts.delete','skills.versions.delete']) {
            assert.equal(ids('prosím '+op)[0],op);
            assert.equal(ids(op.replaceAll('.','_'))[0],op);
            for (const q of ['nepřeji si '+op, op+'? Ne!', 'rather than '+op, 'preview '+op])
                assert.deepEqual(ids(q),[],q);
        }
        for (const q of ['files.list, nikoliv files.delete','vypiš soubory, ale nemaž je','list files but do not delete them',
            'list files, it is forbidden to delete files',"list files, I would rather you didn't delete files",
            'list files, deleting files is off limits','vypsat soubory','list files'])
            assert.deepEqual(ids(q),['files.list'],q);
        for (const q of ['vypsat dávky','list batches','list batches, it is forbidden to cancel batch'])
            assert.deepEqual(ids(q),['batches.list'],q);
        for (const q of ['nikoliv files.list','files.list? Ne!','do not list files','it is forbidden to list files','list files is off limits',"I would rather you didn't list files"]) assert.deepEqual(ids(q),[],q);
    }
    await t.test('catalogue assertions completed', () => {
        assert.ok(checked>0);
        assert.equal(checked,catalog.length*6);
    });
});

test('value time wins over reread time, daily credit and grant expiry have distinct boundaries', () => {
    const now = Date.parse('2026-01-02T00:00:10Z');
    const dt = sec => new Date(now+1000*sec).toISOString();
    const o = {kind:'platform-balance',scopeId:'org',source:'billing',evidence:'observed',unit:'USD',
        remaining:8,available:true,checkedAt:dt(-1),validUntil:dt(120)};
    const review = (observations,overrides={}) => fundingReview({workload:'platform',scope:{organization:'org',project:'p'},
        unit:'USD',estimatedAmount:5,observations,...overrides},now).observations;
    const failure = {...o,remaining:null,available:false,checkedAt:dt(-4),outcome:'credit_balance_exhausted'};
    const g = {...o,kind:'platform-grant',grantId:'g',checkedAt:dt(-8)};
    const expired = {...g,expiresAt:dt(0),checkedAt:dt(-4)};
    for (const reverse of [true,false]) {
        const fits = (...rows) => review(reverse ? rows.reverse() : rows).some(r=>r.eligibleEstimateFits===true);
        assert.equal(fits({...o,dataAsOf:dt(-5)},failure),false);
        assert.equal(fits({...o,dataAsOf:dt(-2)},failure),true);
        assert.equal(fits(g,expired),false);
        assert.equal(fits(g,expired,{...g,checkedAt:dt(-1),expiresAt:dt(100)}),true);
        assert.equal(fits({...g,grantId:'other'},expired),true);
    }
    const daily = dataAsOf => review([{...o,dataAsOf,kind:'daily-sharing',scopeId:'p',modelGroup:'group',unit:'tokens'}],
        {unit:'tokens',sharingEligible:true,modelGroup:'group'})[0];
    assert.equal(daily('2026-01-02T00:59:59+01:00').fresh,false);
    assert.equal(daily(dt(-10)).eligibleEstimateFits,true);
    assert.throws(()=>estimateWork({forecast:{tpmHeadroomToken:1}}),/forecast\.tpmHeadroomTokens/);
    assert.throws(()=>estimateWork({context:{additonalInputTokens:1}}),/context\.additionalInputTokens/);
});

test('tool and stream evidence stays bound to its original payload and decision', () => {
    const a = {type:'mcp_approval_response',id:'a',approval_request_id:'r',approve:true};
    const pair = changes => responseOutputIssue({status:'completed',output:[a,{...a,id:'b',...changes}]});
    assert.equal(pair({approve:false}),'output-conflicting-approval');
    assert.equal(pair({}),'output-duplicate-approval');
    assert.equal(pair({approval_request_id:'s',approve:false}),undefined);
    const tool = {type:'mcp_call',name:'test',server_label:'test',id:'a',status:'completed',arguments:'{}',output:'A'};
    for (const phase of ['added','done']) {
        for (const changes of [{output:'B'},{arguments:'{"x":1}'},{status:'failed'},{server_label:'other'}]) {
            const stream = trackResponseContent();
            stream.observe({type:'response.output_item.'+phase,output_index:0,item:tool});
            assert.equal(stream.verify({status:'completed',output:[{...tool,...changes}]}).state,'mismatch');
        }
    }
    const msg = {type:'message',role:'assistant',id:'m',status:'completed',phase:'commentary',content:[{type:'output_text',text:'Hi'}]};
    assert.ok(!responseOutputKinds({output:[msg]}).includes('text'));
    assert.ok(responseOutputKinds({output:[{...msg,phase:'final_answer'}]}).includes('text'));
});

test('a conversation verifies the returned annotation offsets and structural caller identity', async () => {
    const check = async (input,output) => {
        const events = [], original = process.exitCode;
        const client = await buildClient('fixture',join(import.meta.dirname,'../agents-sdk'),
            async()=>Response.json({object:'list',has_more:false,data:[output]}),'admin-fixture');
        try {
            process.exitCode = 0;
            await runInvocation(client,{action:'conversations.items.create',id:'conv_sample',request:{items:[input]}},e=>events.push(e));
            return events.at(-1).receipt.conversationItems.verification;
        } finally { process.exitCode=original; }
    };
    const f = {type:'function_call',name:'test',id:'fc_1',call_id:'call_orig',namespace:'billing',arguments:'{}',status:'completed',async:true,caller:{type:'direct'}};
    assert.equal(await check(f,structuredClone(f)),'verified');
    for (const change of [{caller:{type:'program',caller_id:'other'}},{async:false},{status:undefined,type:'reasoning',summary:[]}])
        assert.equal(await check(f,{...f,...change}),'mismatch');
    const ref = {type:'url_citation',url:'https://example.test/a',title:'Zdroj',start_index:0,end_index:2};
    const msg = annotations => ({type:'message',role:'assistant',id:'msg_a',status:'completed',phase:'final_answer',
        content:[{type:'output_text',text:'Hi světe 🦊',annotations}]});
    assert.equal(await check(msg([ref]),msg([ref])),'verified');
    const segment=(text,annotations=[])=>({type:'output_text',text,annotations});
    for (const prefix of ['x','🚀','🚀x','ú','u\u0301','👩‍💻','日本🇨🇿']) {
        const points=[...prefix].length;
        const input={...msg([]),content:[segment(prefix),segment('AB',[{...ref,end_index:1}])]};
        for (const shift of [0,1]) {
            const start_index=points+shift;
            const combined={...msg([]),content:[segment(prefix+'AB',[{...ref,start_index,end_index:start_index+1}])]};
            assert.equal([...combined.content[0].text][start_index],shift?'B':'A');
            assert.equal(await check(input,combined),shift?'mismatch':'verified',prefix);
        }
    }
    for (const changed of [[],[{...ref,title:'Other'}],[{...ref,end_index:1}]])
        assert.equal(await check(msg([ref]),msg(changed)),'mismatch');
});

test('retry publication needs coherent receipts and typed input on every line', async t => {
    const root = mkdtempSync(join(tmpdir(),'legatus-retry-'));
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    const file = (id,rows) => {
        const path=join(root,id+'.jsonl'), text=rows.map(row=>JSON.stringify(row)+'\n').join('');
        writeFileSync(path,text);
        return {fileId:id,path,bytes:Buffer.byteLength(text),sha256:createHash('sha256').update(text).digest('hex')};
    };
    const model='fixture', input='čtení 🦊', req={model,input}, url='/v1/responses';
    let run=0;
    async function plan(body,{override={},resourceStatus,transfer={},endpoint=url,custom='B'}={}) {
        const rows=[endpoint===url?req:{model,messages:[{role:'user',content:'x'}]},body].map((body,i)=>({custom_id:i?custom:'A',body,method:'POST',url:endpoint}));
        const data = file('file_in',rows);
        const errors = file('file_err',rows.map((r,i)=>({id:'line_'+i,custom_id:r.custom_id,response:null,error:{code:'batch_expired',message:'expired'}})));
        const batch={object:'batch',endpoint,id:'batch_f',input_file_id:'file_in',status:'expired',created_at:10,
            expires_at:100,expired_at:100,error_file_id:'file_err',request_counts:{total:2,failed:2,completed:0},...override};
        const wait={kind:'result',receipt:{action:'batches.wait',requestedId:'batch_f'},data:{batch,files:[{...errors,type:'error'}]}};
        const retryPath=join(root,'new'+(run++)+'.jsonl');
        const options={wait,input:{receipt:{action:'files.content',requestedId:'file_in',resourceStatus,...transfer},data},retryPath};
        try {
            await assert.rejects(planBatchRecovery({...options,preview:true}),/omit retryPath/);
            await assert.rejects(planBatchRecovery({...options,preview:'false'}),/boolean preview/);
            const dry=await planBatchRecovery({...options,preview:true,retryPath:undefined});
            assert.equal(existsSync(retryPath),false);
            assert.equal(dry.retryPath,null);
            assert.deepEqual(dry.decisions.map(row=>row.customId),['A',custom]);
            assert.equal(dry.decisions[0].retryCandidate,true);
            assert.equal(dry.decisions[0].reason,'expiredUnexecuted');
            const out=await planBatchRecovery(options);
            assert.equal(out.decisions,undefined);
            assert.equal(dry.canPublish,out.canPublish);
            assert.equal(dry.decisions[1].retryCandidate,!out.invalidRetryIds.includes(custom));
            if(out.invalidRetryIds.includes(custom)) assert.match(dry.decisions[1].reason,/^invalid-/);

            assert.equal(out.submitted,false);
            assert.equal(existsSync(retryPath),out.canPublish);
            if(out.canPublish) assert.deepEqual(readFileSync(retryPath),readFileSync(data.path));
            return out.canPublish;
        } catch(e) { assert.equal(existsSync(retryPath),false); throw e; }
    }
    const rows = Array.from({length:15}, (_,i)=>({method:'POST',url,custom_id:'č-'+i,
        body:i===0 ? req : {...req,temperature:'0'}}));
    const data=file('file_preview',rows);
    const errors=file('file_preview_errors',rows.map((r,i)=>({id:'line_'+i,custom_id:r.custom_id,response:null,
        error:{code:'batch_expired',message:'expired'}})).reverse());
    const batch={object:'batch',endpoint:url,id:'batch_f',input_file_id:data.fileId,status:'expired',
        created_at:10,expires_at:100,expired_at:100,error_file_id:errors.fileId,request_counts:{total:15,failed:15,completed:0}};
    const json=(name,value)=>{const path=join(root,name+'.json');writeFileSync(path,JSON.stringify(value));return path;};
    const config={preview:true,
        inputReceiptPath:json('input',{receipt:{action:'files.content',requestedId:data.fileId},data}),
        waitReceiptPath:json('wait',{receipt:{action:'batches.wait',requestedId:'batch_f'},data:{batch,files:[{...errors,type:'error'}]}})};
    const cli=(opts,...extra)=>spawnSync(process.execPath,[fileURLToPath(new URL('../openai-workbench.mjs',import.meta.url)),
        'batch.plan',json('config',opts),...extra],{encoding:'utf8'});
    const dry=cli(config);
    assert.equal(dry.status,0,dry.stderr);
    const result=JSON.parse(dry.stdout);
    assert.equal(result.canPublish,false);
    assert.equal(result.invalidRetryIds.length,12);
    assert.deepEqual(result.decisions.map(d=>d.customId),rows.map(r=>r.custom_id));
    assert.equal(result.decisions[0].retryCandidate,true);
    assert.equal(result.decisions.at(-1).retryCandidate,false);
    assert.match(result.decisions.at(-1).reason,/^invalid-/);
    const retryPath=join(root,'unwanted.jsonl');
    const {preview:ignored,...exportPlan}=config;
    for(const flag of ['--preview','--dry-run','--read-only',null]){
        const rejected=cli({...exportPlan,retryPath,...(!flag?{preveiw:true}:{})},...flag?[flag]:[]);
        assert.equal(rejected.status,1);
        assert.equal(existsSync(retryPath),false);
    }
    const invalid=cli({...config,retryPath});
    assert.equal(invalid.status,1);
    assert.match(invalid.stderr,/omit retryPath/);
    assert.equal(existsSync(retryPath),false);
    async function returned(endpoint,request,reported) {
        const input=file('file_in',[{custom_id:'key',body:request,method:'POST',url:endpoint}]);
        const out=file('file_out',[{id:'line_1',custom_id:'key',response:{request_id:'req_1',status_code:200,body:reported},error:null}]);
        const batch={object:'batch',endpoint,id:'batch_f',input_file_id:'file_in',status:'completed',
            output_file_id:'file_out',request_counts:{total:1,failed:0,completed:1}};
        const result=await planBatchRecovery({wait:{receipt:{action:'batches.wait',requestedId:'batch_f'},data:{batch,files:[{...out,type:'output'}]}},
            input:{receipt:{action:'files.content',requestedId:'file_in'},data:input}});
        return result.tally.returned;
    }
    const message={role:'assistant',content:'Done'};
    for (const matches of [false,true]) {
        assert.equal(await returned(url,{model,input,previous_response_id:'resp_one'},
            {object:'response',model,id:'resp_new',status:'completed',previous_response_id:matches?'resp_one':'resp_two',
             output:[{type:'message',id:'msg_done',role:'assistant',status:'completed',content:[{type:'output_text',text:'Hi'}]}]}),Number(matches));
        assert.equal(await returned('/v1/chat/completions',{model,messages:[{role:'user',content:'Hi'}],reasoning_effort:'high'},
            {object:'chat.completion',id:'chatcmpl-demo',model,created:120,choices:[{index:0,message,finish_reason:'stop'}],
             reasoning_effort:matches?'high':'low'}),Number(matches));
    }
    const tools=[{type:'function',name:'test',parameters:{type:'object'},strict:false}];
    const addon={type:'additional_tools',role:'developer',tools};
    const withAddon=a=>({model,input:[a,{role:'user',content:input}]});
    assert.equal(await plan(withAddon(addon)),true);
    for(const body of [withAddon({...addon,role:'user'}),withAddon({type:'additional_tools',tools}),
        {...req,temperature:'0'},{...req,parallel_tool_calls:1},{...req,tools:[{}]},withAddon({type:'function_call_output'})])
        assert.equal(await plan(body),false);
    await assert.rejects(plan(req,{override:{expired_at:1}}),/timeline/);
    await assert.rejects(plan(req,{resourceStatus:'error'}),/inconsistent/);
    for(const transfer of [{status:'canceled'},{status:'FAILED'},{phase:'unknown'},
        {verification:{state:'unverified'}},{resourceStatus:'future-state'},{ok:'false'}])
        await assert.rejects(plan(req,{transfer}),/inconsistent/);
    assert.equal(await plan(req,{transfer:{status:'completed',httpStatus:200,verification:{state:'verified'}}}),true);
    await assert.rejects(plan(req,{custom:'\u200b'}),/custom_id/);
    for(const calls of [[null],[{type:'function',id:'k',function:{name:'f',arguments:'{}'}}]]) {
        const body={model,messages:[{role:'assistant',tool_calls:calls}]};
        assert.equal(await plan(body,{endpoint:'/v1/chat/completions'}),calls[0]!==null);
    }
});

test('transcript and benchmark comparisons preserve meaningful distinctions', () => {
    assert.equal(transcriptMatches('A dál?','a dál.'),true);
    for(const [a,b] of [['1 MB','1 Mb'],['5MW','5mW'],['!ready','ready']]) assert.equal(transcriptMatches(a,b),false);
    const run = (profile,ref) => ({caseId:'c',profile,report:{findings:[{id:'A1',title:'Finding',status:'observed',uncertainty:'',evidence:[ref]}]}});
    const score = (...runs) => benchmark({cases:[{id:'c',expected:['A1']}],runs});
    assert.deepEqual(score(run('a','None.'),run('b','test.js:4')).samples.map(x=>x.accepted),[0,1]);
    assert.throws(()=>score(run('a','test.js:4'),run('a\u200b','test.js:5')),/profile identity/);
});
