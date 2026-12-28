import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {run} from './invoke-fixture.mjs';
import {buildClient,runWorkspace} from '../openai-agents.mjs';
import {hash,recover} from '../openai-recovery.mjs';
import {cacheComparison} from '../openai-paired.mjs';

const model='gpt-6.2-sol', input=[{role:'user',content:'Odpověz 一'}];
const usage={input_tokens:4,output_tokens:1,total_tokens:5,input_tokens_details:{cached_tokens:2,cache_write_tokens:0}};
const base={object:'response',id:'resp_known',model,store:false,status:'completed',usage,service_tier:'default',
    output:[{id:'msg_t',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'一',annotations:[]}]}]};
function sse(created,final) {
    const events=[{type:'response.created',sequence_number:0,response:{...created,output:[],status:'in_progress',usage:null}},
        {type:'response.completed',sequence_number:1,response:final}];
    return new Response(events.map(x=>'event: '+x.type+'\ndata: '+JSON.stringify(x)+'\n\n').join(''),
        {headers:{'content-type':'text/event-stream'}});
}
test('direct Responses compare explicit history across payloads, optional echoes and stream boundaries',async()=>{
    for(const [field,requested,matching,foreign] of [
        ['previous_response_id','resp_a','resp_a','resp_b'],
        ['conversation',{id:'conv_a'},'conv_a',{id:'conv_b'}],
    ]){
        const send=(stream,a,b=a,req=requested)=>run('responses.create',{model,input,store:false,[field]:req,stream},{},
            ()=>stream?sse({...base,[field]:a},{...base,[field]:b}):Response.json({...base,[field]:b}));
        for(const stream of [false,true]){
            for(const bad of [foreign,null,[matching],{id:null}]){
                const result=await send(stream,matching,bad);
                assert.equal(result.exit,1,JSON.stringify(result));
                assert.equal(result.receipt.resourceId,base.id);
                assert.equal(result.receipt.nextStep,'review');
                assert.equal(result.receipt.historyVerification,'conflicting');
                if(stream)assert.equal(result.outcome,'response-history-unverified');
                else assert.equal(result.receipt.responseCompletion,'review-required');
            }
            const ok=await send(stream,requested,matching);
            assert.equal(ok.exit,0);
            assert.equal(ok.receipt.historyVerification,'matching');
            assert.equal(ok.receipt.nextStep,'inspect-output');
            const missing=await send(stream,undefined);
            assert.equal(missing.exit,0);
            assert.equal(missing.receipt.historyVerification,'not-reported');
        }
        const earlier=await send(true,foreign,matching);
        assert.equal(earlier.receipt.historyVerification,'conflicting');
        assert.equal(earlier.exit,1);
        assert.equal((await send(false,matching,matching,[matching])).calls.length,0);
    }
});
test('recovery pins conversation before handoff and preserves independently inspectable usage warnings after acknowledgment',async()=>{
    let response={...base,conversation:{id:'conv_a'}};
    const plan={project:'proj_fixture',resourceId:base.id,expectedConversation:'conv_a'};
    const client=await buildClient('test',new URL('../agents-sdk/',import.meta.url),async()=>Response.json(response));
    const dir=await mkdtemp(join(tmpdir(),'legatus-usage-'));
    try{
        await assert.rejects(recover({...plan,expectedConversation:{id:'conv_b'}},client,dir),/conversation/i);
        for(const [i,counts] of [{},{input_tokens:4},{input_tokens:4,output_tokens:1},usage,undefined].entries()){
            const resourceId='resp_case'+i;
            response={...response,id:resourceId,usage:counts};
            const before=await recover({...plan,resourceId},client,dir);
            const after=await recover({...plan,resourceId,acknowledge:before.handoff.digest},client,dir);
            assert.equal(after.handoff.acknowledged,true);
            assert.equal(after.contentVerified,false);
            assert.equal(after.responseUsageVerification.state,i<3?'unverified':i===3?'verified':'not-reported');
            if(i<3){
                const record=JSON.parse(await readFile(join(dir,after.usageReviewKey+'.json'),'utf8'));
                assert.equal(record.resourceId,resourceId);
                assert.equal(record.digest,hash(response.output));
                assert.equal(record.responseUsageVerification.reason,'token-count');
                assert.equal(after.responseUsageVerification.reason,'token-count');
            }
        }
        response={...response,id:plan.resourceId,usage:{...usage,total_tokens:6}};
        await assert.rejects(recover(plan,client,dir),/token-total/);
    }finally{await rm(dir,{recursive:true,force:true,maxRetries:4});}
});

test('same cache answer cannot mask an incompatible context, role, setting or resource',()=>{
    const request={input,model,store:false,reasoning:{effort:'low'},conversation:'conv_a'};
    const update={type:'configuration_update',tools:{add:[{definition:{type:'function',name:'test',parameters:{type:'object',properties:{}}}}]}};
    const pair={expected:'一',runs:[{request,response:{...base,conversation:{id:'conv_a'},reasoning:{effort:'low'}}},
        {request:{...request,input:[...input,update]},response:{...base,id:'resp_b',conversation:'conv_a'}}]};
    assert.equal(cacheComparison(pair).pairs[0].cachedDelta,0);
    for(const [key,a,b] of [['temperature',0,0.8],['top_p',1,.5],['max_output_tokens',200,201],['max_tool_calls',1,5]]){
        const same=structuredClone(pair);
        for(const row of same.runs)row.response[key]=a;
        assert.equal(cacheComparison(same).pairs[0].cachedDelta,0);
        same.runs[1].response[key]=b;
        assert.throws(()=>cacheComparison(same),/Conflicting cache context/);
        for(const row of same.runs)row.request[key]=a;
        assert.throws(()=>cacheComparison(same),/Conflicting cache context/);
    }
    for(const extra of [{conversation:{id:'conv_b'}},{instructions:'other'},{reasoning:{effort:'high'}},
        {previous_response_id:'resp_x'},{object:'other'},{id:['resp_b']},{created_at:7,completed_at:6}]){
        const altered=structuredClone(pair);
        Object.assign(altered.runs[1].response,extra);
        assert.throws(()=>cacheComparison(altered),undefined,JSON.stringify(extra));
    }
});
test('an array is never a Workspace identity, including after a real 202 response',async()=>{
    const prev=process.exitCode;
    try{
        const id='agtch_abc';
        for(const trigger of [true,false]){
            process.exitCode=0;
            const emitted=[];let calls=0;
            await runWorkspace('fixture_workspace_token',{id,action:trigger?'workspace.trigger':'workspace.status',
                request:trigger?{input:'fixture'}:{run_id:['apirun_123']}},row=>emitted.push(row),async()=>{
                calls++;
                return Response.json({agent_trigger_run_id:['apirun_123'],conversation_url:'https://chatgpt.com/c/abc'},{status:202});
            });
            assert.equal(calls,trigger?1:0);
            assert.notEqual(process.exitCode,0);
            const result=emitted.at(-1);
            assert.equal(result.receipt?.workspaceRunId,undefined);
            if(trigger)assert.equal(result.outcomeUnconfirmed,true);
        }
    }finally{process.exitCode=prev;}
});

test('direct output instructions distinguish empty, commentary, tool calls and conflicting storage even on HTTP success',async()=>{
    const message=base.output[0];
    const tool={id:'fc_test',type:'function_call',name:'test',call_id:'call_demo',status:'completed',arguments:'{}'};
    for(const [output,store,kind,instruction] of [
        [[],false,'empty','review'],
        [[{...message,content:[{type:'output_text',text:' \t \n',annotations:[]}]}],false,'empty','review'],
        [[{...message,phase:'commentary'}],false,'empty','review'],
        [[tool],false,'tool-call','review'],
        [[message],false,'text','inspect-output'],
        [[message],true,'text','review']
    ]){
        const {exit,calls,receipt:r}=await run('responses.create',{input:'Hi',model,store:false},{},{...base,store,output});
        assert.deepEqual(calls,['/v1/responses']);
        assert.deepEqual([exit,r.responseCompletion,r.storeVerification,r.responseOutputKinds,r.nextStep],
            [Number(store),store?'review-required':'completed',store?'conflicting':'matching',[kind],instruction]);
    }
});

test('Same response text with an unexpected parent cannot establish a history-bound batch result',async t=>{
    const {checkBatchContent}=await import('../openai-batch-recovery.mjs');
    const {createHash}=await import('node:crypto');
    const {writeFile}=await import('node:fs/promises');
    const dir=await mkdtemp(join(tmpdir(),'legatus-history-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const row=async(fileId,object)=>{
        const bytes=Buffer.from(JSON.stringify(object)+'\n');
        await writeFile(join(dir,fileId),bytes);
        return {fileId,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
    };
    const custom_id='a',batch={object:'batch',id:'batch_a',input_file_id:'file-in',output_file_id:'file-out',
        status:'completed',endpoint:'/v1/responses',request_counts:{total:1,completed:1,failed:0}};
    for(const [key,a,b] of [['previous_response_id','resp_a','resp_b'],['conversation',{id:'conv_a'},'conv_b']]){
        for(const [requested,reported,ok] of [[a,a,true],[a,b,false],[a,null,false],[undefined,b,false],
            [a,undefined,false],[undefined,null,true],[undefined,undefined,true],[null,a,false]]){
            const original=await row('file-in',{custom_id,method:'POST',url:batch.endpoint,
                body:{model,input:'Echo: 一',store:false,[key]:requested}});
            const output=await row('file-out',{id:'batch_req_x',custom_id,error:null,response:{status_code:200,
                request_id:'req_a',body:{...base,[key]:reported}}});
            const plan={batch,input:original,output,target:{kind:'after-prefix',prefix:'Echo: ',
                batchId:batch.id,inputSha256:original.sha256}};
            const res=await checkBatchContent(plan,join(dir,original.fileId),join(dir,output.fileId));
            assert.equal(res.state,ok?'matches-key':'unverified',JSON.stringify({key,requested,reported,res}));
            assert.equal(res.delivery.state,'input-ids-verified');
            assert.equal(res.retryAuthorized,false);
        }
    }
});
test('Unrequested history on a new response differs from reading an existing one',async()=>{
    for(const link of [{previous_response_id:'resp_unexpected'},{conversation:{id:'conv_other'}}]){
        const reply={...base,...link};
        for(const stream of [false,true]){
            const made=await run('responses.create',{input,model,stream}, {},()=>stream?sse(reply,reply):Response.json(reply));
            assert.equal(made.exit,1);
            assert.equal(made.receipt.nextStep,'review');
            assert.match(made.receipt.historyIssue,/not-requested/);
        }
        const read=await run('responses.retrieve',{}, {id:base.id}, reply);
        assert.equal(read.exit,0);
        assert.equal(read.receipt.historyVerification,'observed');
    }
});

test('Workspace retains the observed run, never infers completion from a trigger or accepts a malformed state',async()=>{
    const previous=process.exitCode;
    try{
        for(const [status,classification] of [[undefined,null],[null,null],['accepted',null],['completed',null],
            ['in_progress',null],['suspended',null],['failed','unverified'],['COMPLETED','unknown'],['future','unknown'],
            [3,'unverified'],[['queued'],'unverified'],['','unverified']]){
            process.exitCode=0;
            const emitted=[];
            await runWorkspace('fixture_workspace_token',{id:'agtch_abc',action:'workspace.trigger',
                request:{input:'fixture'}},row=>emitted.push(row),async()=>Response.json({
                agent_trigger_run_id:'apirun_123',status,conversation_url:'https://chatgpt.com/c/abc'},{status:202}));
            const receipt=emitted.at(-1).receipt;
            assert.equal(receipt.workspaceRunId,'apirun_123');
            assert.equal(receipt.resourceStatus,classification?undefined:'accepted',String(status));
            assert.equal(receipt.resourceStatusClassification,classification??undefined);
            assert.equal(process.exitCode,classification?1:0);
        }
    }finally{process.exitCode=previous;}
});

test('a different ID on read has explicit identity evidence even on HTTP 200',async()=>{
    for(const [action,object,id] of [['responses.retrieve','response','resp_known'],
            ['batches.retrieve','batch','batch_known'],['files.retrieve','file','file-known']]){
        for(const other of [id+'2',null]){
            const out=await run(action,{}, {id},{object,id:other,status:'completed',output:[]});
            assert.equal(out.exit,1);
            assert.equal(out.receipt.httpStatus,200);
            assert.equal(out.receipt.resourceVerification?.reason,other?'unexpected-id':'unverified-resource');
            assert.equal(out.receipt.resourceVerification.state,other?'mismatch':'unverified');
            assert.equal(out.data,undefined);
            assert.equal(out.calls.length,1);
            assert.equal(out.calls[0].endsWith('/'+id),true);
        }
    }
});
