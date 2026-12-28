import test from 'node:test';
import assert from 'node:assert/strict';
import {run} from './invoke-fixture.mjs';

const evaluation='sessions.outcomeevaluations.list',id='out_A',session_id='ses_A';
const e1={id:'ev_1',iteration:1,turn_id:'t_1',session_id,outcome_id:id,status:'completed',verdict:'pass'};
const e2={...e1,id:'ev_2',iteration:2,turn_id:'t_2'};
const list=(...data)=>({object:'list',has_more:false,data});
test('a list of evaluations must prove its envelope and one consistent decision per turn and iteration',async()=>{
    const page=(reply,p={})=>run(evaluation,{session_id,...p},{id},reply);
    for(const input of [{...list(),error:{code:'busy'}},{...list(e1),error:'partial'},{...list(),object:'other'},
        {...list(e1),has_more:'false'},{...list(),has_more:undefined},list({...e1,error:{}}),
        list(e1,{...e1,id:'another',verdict:'needs_revision'}),list(e1,{...e1,id:'second'})]){
        const bad=await page(input);
        assert.equal(bad.exit,1);
        assert.equal(bad.receipt.evaluations,undefined);
        assert.notEqual(bad.receipt.pagination?.state,'complete');
    }
    const ok=await page(list({...e2,status:'failed',error:{code:'fail'},verdict:null},e1));
    assert.deepEqual(ok.receipt.evaluations.map(x=>x.state),['failed','pass']);
    assert.equal(ok.exit,0);
    const failed=await run('sessions.outcomeevaluations.retrieve',{session_id,outcome_id:id},{id:e1.id},
        {...e1,status:'failed',error:{code:'evaluation_error'},verdict:null});
    assert.equal(failed.receipt.evaluations[0].state,'failed');
    assert.equal((await page(list())).receipt.pagination.state,'complete');
});

const project='proj_1',rate={object:'project.rate_limit',model:'gpt-6.2-sol',id:'rl_1',max_tokens_per_1_minute:100,max_requests_per_1_minute:3};
const health={object:'health.alert_rule',id:'alert_a'};
const parent='vs_1';
const file={object:'vector_store.file',status:'completed',vector_store_id:parent,id:'file_1',created_at:102};
const file2={...file,id:'file_2',created_at:101};
test('limits and duplicate identities also apply to early and custom list handlers',async()=>{
    for(const [route,scope,arg,a,b,type='list'] of [
        [evaluation,id,{session_id},e1,e2],
        ['admin.projects.rates.list',project,{},rate,{...rate,id:'rl_2'}],
        ['admin.health.rules.list',undefined,{},health,{...health,id:'alert_b'},'page'],
        ['admin.projects.health.rules.list',project,{},health,{...health,id:'alert_b'},'page'],
        ['vectorstores.batches.files','vsfb_1',{vector_store_id:parent},file,file2],
    ]){
        const invoke=(data,limit,extra)=>run(route,{...arg,limit},{id:scope},{...list(...data),object:type,...extra});
        const ok=await invoke([a,b],2);
        assert.equal(ok.exit,0,route+JSON.stringify(ok));
        const over=await invoke([a,b],1);
        assert.equal(over.receipt.pagination?.reason,'page-limit',route);
        assert.equal(over.exit,1);
        assert.equal((await invoke([a,a],2)).exit,1,route);
        const both=await invoke([a,a],1);
        assert.ok(both.receipt.pagination?.also?.includes('duplicate-id'),route);
        assert.equal((await invoke([a],0)).calls.length,0);
        if(type==='list')assert.equal((await invoke([a],1,{first_id:'wrong'})).exit,1);
    }
    const entry={object:'agent.environment.file',environment_id:'env_1',path:'/tmp/crème',size_bytes:4};
    const files=await run('environments.files.list',{},{id:'env_1'},
        {...list(entry,{...entry,path:'/tmp//crème'}),object:'page'});
    assert.equal(files.receipt.pagination?.reason,'duplicate-path');
    assert.equal(files.exit,1);
});
test('indexing file continuations preserve direction and cannot cross either cursor or a disordered page',async()=>{
    const request=(p,extra)=>run('vectorstores.batches.files',{vector_store_id:parent,...p},{id:'vsfb_1'},
        {...list(file,file2),first_id:file.id,last_id:file2.id,has_more:true,...extra});
    for(const key of ['before','after'])for(const val of [file.id,file2.id]){
        const conflict=await request({[key]:val});
        assert.equal(conflict.exit,1);
        assert.ok(!conflict.receipt.pagination?.after && !conflict.receipt.pagination?.before);
    }
    const wrong=await request({order:'asc'});
    assert.equal(wrong.exit,1);
    assert.equal(wrong.receipt.listOrderVerification.state,'mismatch');
    assert.equal(wrong.receipt.pagination.after,undefined);
    assert.equal((await request({order:'other'})).calls.length,0);
    const forward=await request({order:'desc'});
    assert.equal(forward.exit,0);
    assert.equal(forward.receipt.pagination.after,file2.id);
    const back=await request({before:'file_3',order:'desc'});
    assert.equal(back.exit,0);
    assert.equal(back.receipt.pagination.before,file.id);
    assert.equal(back.receipt.pagination.after,undefined);
});
