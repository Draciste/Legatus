import assert from 'node:assert/strict';
import test from 'node:test';
import {runInvocation,operationCatalog} from '../openai-agents.mjs';
import {planLanes} from '../openai-response-lanes.mjs';
import {validLane} from '../openai-responses-steer.mjs';
import {retentionPlan} from '../openai-retention.mjs';
import {responseIssues} from '../openai-batch-recovery.mjs';
import {discover,compactCatalog} from '../openai-workbench.mjs';

const response={model:'gpt-6.3-astra',input:'Example 🕊',max_output_tokens:128};
const step=(key,stream_id=key,from)=>({key,...stream_id===null?{}:{stream_id},...from?{from}:{},response});
const waves=[[step('root',null),step('other')],[step('fork','branch','root')],[step('tail',null,'root')]];
async function run(waves,change=()=>{}){
    const previous=process.exitCode,sent=[],outputs=[];
    class Socket extends EventTarget{
        readyState=1;
        send(raw){
            const frame=JSON.parse(raw);
            sent.push(frame);
            const n=sent.length;
            const source={object:'response',model:response.model,id:'resp_'+n,previous_response_id:frame.previous_response_id??null,
                store:false,status:'in_progress',output:[]};
            const complete={...source,status:'completed',output:[{id:'msg_'+n,type:'message',role:'assistant',
                status:'completed',content:[{type:'output_text',annotations:[],text:'Odpověď '+n}]}]};
            const fire=(type,res,seq)=>{
                const event={type,response:res,stream_id:frame.stream_id,sequence_number:seq};
                change(event,n);this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(event)}));
            };
            fire('response.created',source,0);
            setTimeout(()=>fire('response.completed',complete,1),n===1?10:1);
        }
        close(){this.readyState=3;}
    }
    const client={baseURL:'https://api.openai.com/v1',apiKey:'test-only',WebSocketTransport:Socket};
    try{
        process.exitCode=0;
        await runInvocation(client,{action:'responses.lanes',request:{waves},timeoutSeconds:2},v=>outputs.push(v));
        return {...outputs.at(-1),sent,code:process.exitCode};
    }finally{process.exitCode=previous;}
}
test('WebSocket names are distinct from HTTP body fields and each wave respects the connection budget',()=>{
    for(const lane of ['a','x'.repeat(256),'a-b_c.d'])assert.equal(validLane(lane),true);
    for(const lane of ['','x'.repeat(257),'🤔','ok\n','a:b','a/x','a b','a\\x',null,['one']])assert.equal(validLane(lane),false);
    for(const batch of [false,true])assert.ok(responseIssues({...response,stream_id:'main'},batch).includes('stream_id'));
    const steps=Array.from({length:33},(_,i)=>step('k'+i));
    const valid=[steps.slice(0,16),steps.slice(16,32),[step('default',null)]];
    assert.equal(planLanes({waves:valid}).named,32);
    for(const bad of [[steps.slice(0,17)],[...valid,[steps[32]]],[[step('x'),step('y','x')]],
        [waves[0],waves[1].concat(waves[2])],[waves[0],waves[2],waves[1]],[[step('x','x','future')]]]){
        assert.throws(()=>planLanes({waves:bad}));
    }
});
test('Interleaved lanes use their own first IDs, fork before advancing and never retry expired parents',async()=>{
    const ok=await run(waves);
    assert.equal(ok.code,0,JSON.stringify(ok));
    assert.deepEqual(ok.sent.map(f=>f.previous_response_id),[undefined,undefined,'resp_1','resp_1']);
    assert.ok(ok.sent.every(f=>f.store===false));
    assert.deepEqual(ok.data.map(row=>row.key),['other','root','fork','tail']);
    for(const mutate of [(event)=>{event.stream_id='unknown';},event=>{event.response.id='resp_2';},
        event=>{event.response.store=true;},event=>{event.response.previous_response_id='resp_other';},
        event=>{event.type='error';event.error={code:'previous_response_not_found'};delete event.response;}]){
        const bad=await run(waves,(event,n)=>{if(n===1&&event.type==='response.completed')mutate(event);});
        assert.equal(bad.code,1);assert.equal(bad.sent.length,2);
        assert.equal(bad.receipt.steps[0].responseId,'resp_1');
        assert.equal(bad.receipt.automaticReplay,false);
        assert.match(bad.receipt.nextStep,/cost/);
    }
});
test('Storage intent survives full, compact and discovery catalogs and is evaluated before dispatch',()=>{
    for(const item of [operationCatalog()['responses.pilot'],discover('responses.pilot',1).matches[0],
        compactCatalog().find(x=>x.action==='responses.pilot')]){
        assert.equal(item.mutatesRemoteState,true);
        assert.equal(item.storagePolicy.otherwise,false);
        assert.equal(item.storagePolicy.condition,'request.recoveryProject');
    }
    const projectId='proj_checked',projectSettings={data:{object:'project.data_retention',type:'zero_data_retention'},
        receipt:{projectSettings:{projectId},httpStatus:200,action:'admin.projects.retention.retrieve'}};
    const evaluate=(request,action)=>retentionPlan({projectId,request,action,projectSettings});
    assert.equal(evaluate({background:true,store:true}).recommendation,'review-default-background');
    for(const completion_window of ['2h','8h']){
        const check=evaluate({background:true,store:false,background_options:{completion_window}});
        assert.equal(check.recommendation,'collect-during-temporary-window');
        assert.equal(check.storeOverride,'forced-false');
        assert.equal(check.remotePersistence,'unverified');
    }
    assert.equal(evaluate({},'responses.pilot').intent.store,false);
    assert.equal(evaluate({recoveryProject:projectId},'responses.pilot').intent.store,true);
    assert.throws(()=>evaluate({recoveryProject:'proj_unknown'},'responses.pilot'));
    assert.equal(retentionPlan({projectId:'proj_else',projectSettings}).policy,'unknown');
});
