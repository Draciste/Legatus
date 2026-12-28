import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {buildClient,runInvocation} from '../openai-agents.mjs';
import {traceReview} from '../openai-session-evidence.mjs';

const runtime=path.resolve(import.meta.dirname,'../agents-sdk');
const session_id='sess_one', filename='/workspace/outputs/Žluťoučký 🦋 文';
const meta={object:'agent.session.artifact',id:'art_first',environment_id:'env_one',session_id,
    turn_id:'turn_two',path:filename,created_at:1002,size_bytes:5};
const turn={object:'agent.session.turn',id:'turn_two',session_id,agent_id:'agt_one',subagent_id:null,status:'completed',
    created_at:1000,started_at:1001,completed_at:1003,error:null,usage:null};
const trace={object:'agent.session.trace',id:'trace_one',created_at:1003,session_id,otlp:{}};
const expected_sha256=createHash('sha256').update('hello').digest('hex');
const query={turn_id:turn.id,environment_id:meta.environment_id,path:filename,expected_sha256};
const page=(rows,more=false)=>({object:'list',data:rows,first_id:rows[0]?.id??null,last_id:rows.at(-1)?.id??null,has_more:more});
const sources=[turn,page([{...meta,turn_id:'turn_old',id:'art_before'}],true),page([meta]),meta,'hello'];
async function run(action,id,request,parts,outputFile){
    const previous=process.exitCode,urls=[],out=[];
    const client=await buildClient('test-only',runtime,async(url,init)=>{
        urls.push({url:new URL(url),method:init.method});
        const data=parts[urls.length-1];
        return typeof data==='string'?new Response(data):Response.json(data??{});
    });
    try {
        process.exitCode=0;
        await runInvocation(client,{action,id,request,...(outputFile?{outputFile}:{})},x=>out.push(x));
        return {code:process.exitCode,urls,...out.at(-1)};
    }finally{process.exitCode=previous;}
}
test('Artifact and trace envelopes and direct detail require every selector even on unfiltered lists',async()=>{
    for(const [action,row] of [['sessions.artifacts.list',meta],['sessions.artifacts.retrieve',meta],['sessions.traces.list',trace]]){
        const list=action.endsWith('.list');
        for(const field of [null,...Object.keys(row)]){
            const item={...row};
            if(field)delete item[field];
            const result=await run(action,list?session_id:row.id,list?{}:{session_id},[list?page([item]):item]);
            assert.equal(result.code,field?1:0,action+' '+field);
            if(field)assert.equal(result.data,undefined);
            if(!field&&row===trace)assert.equal(result.receipt.traceObservation.empty,1);
        }
        if(!list)continue;
        for(const field of ['object','first_id','last_id','has_more','data']){
            const body=page([row]);delete body[field];
            assert.equal((await run(action,session_id,{},[body])).code,1,field);
        }
    }
});
test('Joined artifact recovery reads every page and compares turn, detail and independent bytes before publication',async()=>{
    const dir=await mkdtemp(path.join(tmpdir(),'legatus-session-'));
    const output=path.join(dir,'中文.txt');
    const recover=(changes={},params={})=>run('sessions.artifacts.recover',session_id,{...query,...params},
        Object.assign([...sources],changes),output);
    try{
        for(const [change,parameters,n,kind] of [
            [{},{expected_sha256:['0'.repeat(64)]},0],
            [{0:{...turn,status:'failed'}},{},1,'incomplete'],
            [{0:{...turn,subagent_id:'sub_other'}},{},1,'incomplete'],
            [{0:{...turn,session_id:'other'}},{},1,'incomplete'],
            [{1:page([meta],true)},{max_pages:1},2,'incomplete'],
            [{2:page([{...meta,path:filename.normalize('NFD')}])},{},3,'no-match'],
            [{1:page([meta],true),2:page([{...meta,id:'art_next'}])},{},3,'ambiguous'],
            [{1:page([meta],true)},{},3,'incomplete'],
            [{2:page([{...meta,environment_id:'env_other'}])},{},3,'incomplete'],
            [{3:{...meta,turn_id:'turn_other'}},{},4,'metadata-mismatch'],
            [{3:{...meta,id:'art_other'}},{},4,'metadata-mismatch'],
            [{},{expected_bytes:6},4,'metadata-mismatch'],
            [{4:'other'},{},5,'selected'],[{4:'no'},{expected_sha256:undefined},5,'selected']
        ]){
            const result=await recover(change,parameters);
            assert.equal(result.code,1,JSON.stringify(result));assert.equal(result.urls.length,n);
            if(kind)assert.equal(result.receipt.artifactSelection.state,kind);
            assert.deepEqual(await readdir(dir),[]);
        }
        const ok=await recover();
        assert.equal(ok.code,0,JSON.stringify(ok));
        assert.equal(ok.receipt.artifactSelection.content,'matched');
        assert.equal(ok.receipt.artifactSelection.pages,2);
        assert.equal(ok.urls[2].url.searchParams.get('after'),'art_before');
        assert.ok(ok.urls.every(x=>x.method==='GET'&&!x.url.search.includes('expected')));
        assert.equal(await readFile(output,'utf8'),'hello');
        const sub=await run('sessions.artifacts.recover',session_id,{...query,subagent_id:'sub_new',expected_sha256:undefined},
            [{...turn,subagent_id:'sub_new'},...sources.slice(1)],path.join(dir,'second.txt'));
        assert.equal(sub.code,0,JSON.stringify(sub));
        assert.match(sub.urls[0].url.pathname,/subagents\/sub_new\/turns\/turn_two$/);
        assert.equal(sub.receipt.artifactSelection.content,'unverified');
        const byId=await run('sessions.artifacts.content',meta.id,{session_id,expected_sha256},['other'],path.join(dir,'other.txt'));
        assert.equal(byId.code,1);
        assert.equal(byId.urls[0].url.search,'');
        assert.deepEqual((await readdir(dir)).sort(),['second.txt','中文.txt']);
    }finally{await rm(dir,{recursive:true,force:true});}
});
test('Session observations separate agents and traces, deduplicate re-reads and omit conflicted usage',()=>{
    const agent={...turn,usage:{input_tokens:15,output_tokens:5,total_tokens:20}};
    const child={...agent,id:'delegated',subagent_id:'sub_two'};
    const span={spanId:'a'.repeat(16),traceId:'b'.repeat(32),attributes:[{key:'gen_ai.operation.name',value:{stringValue:'execute_tool'}}]};
    const traces=page([{...trace,otlp:{resourceSpans:[{scopeSpans:[{spans:[span]}]}]}}]);
    const good=traceReview({session_id,pages:[traces,traces],turns:[agent,child,child]});
    assert.equal(good.categories.tool,1);assert.equal(good.distinctSpans,1);assert.equal(good.repeatedTraces,1);
    assert.equal(good.observedTokens,40);assert.equal(good.recorded.length,2);
    for(const k of ['publication','cost','goal'])assert.equal(good[k],'unverified');
    const review=traceReview({session_id,pages:[page([trace])],turns:[agent,turn]});
    assert.equal(review.observedTokens,null);assert.equal(review.conflictingTurns,1);assert.equal(review.empty,1);
    assert.equal(review.reviewRequired,true);
    assert.throws(()=>traceReview({session_id:'other',pages:[traces]}));
});
