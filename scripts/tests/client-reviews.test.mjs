import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewExec,reviewProvider,reviewChatKit,compareWebRTC} from '../openai-client-reviews.mjs';
import {discover} from '../openai-workbench.mjs';

const start={type:'thread.started',thread_id:'t-1'},turn={type:'turn.started'};
const done={type:'turn.completed',usage:{input_tokens:20,cached_input_tokens:9,output_tokens:2}};
const message={type:'item.completed',item:{id:'item_2',type:'agent_message',text:'Sensitive private message 🙂'}};
const command={id:'item_1',type:'command_execution',command:'my-sensitive-command',status:'completed',exit_code:0};
const job={threadId:start.thread_id,runId:'exec_1',exitCode:0};
const finish=item=>({type:'item.completed',item});

test('Codex JSONL distinguishes a completed turn, a failed item, a crash and a second attempt without copying content',()=>{
    const exec=(events,patch={})=>reviewExec({...job,events,...patch});
    const begin={type:'item.started',item:{...command,status:'in_progress',exit_code:null}};
    const steps=[start,turn,begin,finish(command),message,done];
    const result=exec(steps);
    assert.deepEqual(result,exec('\uFEFF'+steps.map(e=>JSON.stringify(e)).join('\r\n')+'\r\n'));
    assert.equal(result.state,'reported-complete');
    assert.equal(result.balance,'unknown');
    assert.equal(result.goalMet,'unverified');
    assert.deepEqual(result.turns[0].usage,{input:20,cached:9,output:2});
    assert.doesNotMatch(JSON.stringify(result),/sensitive/i);
    assert.equal(exec(steps.slice(0,4)).state,'interrupted');
    assert.equal(exec(steps,{exitCode:null}).state,'interrupted');
    assert.equal(exec(steps,{exitCode:1}).state,'failed');
    assert.equal(exec([start,turn,begin,done]).state,'interrupted');
    for(const patch of [{status:'declined'},{exit_code:1},{status:'failed'},{exit_code:null}]){
        const r=exec([start,turn,begin,finish({...command,...patch}),message,done]);
        assert.equal(r.state,'review');
        assert.equal(r.turns[0].state,'completed');
        assert.notEqual(r.turns[0].items[0].state,'reported-complete');
    }
    const fail={type:'turn.failed',error:{message:'do not log'}};
    assert.equal(exec([start,turn,fail,turn,message,done]).state,'failed');
    assert.equal(exec([start,turn,{type:'error'},message,done]).state,'review');
    assert.equal(exec([start,turn,finish({...command,type:'mcp_tool_call',result:{isError:true}}),done]).state,'review');
    for(const events of [[start,turn,message,message,done],[start,done],steps.slice(1),[...steps,{type:'unknown'}],
        [start,turn,{...message,thread_id:'other'},done],[start,turn,begin,message,finish({...command,type:'other'}),done],
        [start,turn,message,{...done,usage:{...done.usage,cached_input_tokens:21}}]])
        assert.equal(exec(events).state,'inconsistent');
    assert.throws(()=>exec('{"type":"item.completed","ty\u0070e":2}'),/JSONL/);
});

test('Codex file changes bind each independent observation by exact path, item, attempt and digest',()=>{
    const path='Ukázka/資料 e\u0301🚀.txt';
    const item={id:'change',type:'file_change',status:'completed',changes:[{kind:'update',path},{kind:'delete',path:'x'}]};
    const p={...job,events:[start,turn,finish(item),done]};
    const a={threadId:job.threadId,runId:job.runId,path,kind:'update',itemId:item.id,sha256:'f'.repeat(64),expectedSha256:'f'.repeat(64),readAfter:true};
    const b={threadId:job.threadId,runId:job.runId,path:'x',kind:'delete',itemId:item.id,absent:true,readAfter:true,complete:true};
    const check=files=>reviewExec({...p,files}).state;
    assert.equal(check([b,a]),'reported-complete');
    for(const k of [{sha256:'e'.repeat(64)},{threadId:'wrong'},{runId:'wrong'},{itemId:'wrong'},{path:path.normalize('NFC')},
        {kind:'add'},{readAfter:false}])assert.equal(check([{...a,...k},b]),'inconsistent');
    for(const rows of [[a],[b],[a,{...b,complete:false}],[a,{...b,absent:false}]])assert.equal(check(rows),'review');
    assert.throws(()=>check([a,b,a]));
});

test('Provider routing checks endpoint, payer, account, model, date and capability without configuring a client',()=>{
    const expected={provider:'aws-bedrock',endpoint:'us-east-1.example.com',account:'tenant1',payer:'tenant1',
        billing:'aws',region:'us-east-1',model:'test-1',capability:'responses',network:'public'};
    const observed={...expected,checkedAt:'2026-03-29T01:59:59+01:00',validUntil:'2026-03-29T03:01:00+02:00',supported:true};
    const at=Date.parse('2026-03-29T01:00:00Z');
    const check=(patch={},now=at)=>reviewProvider({expected,observed:{...observed,...patch}},now);
    assert.equal(check().state,'declared-match');
    for(const [key,value] of Object.entries({provider:'google-cloud',account:'b',endpoint:'other.example.com',payer:'b',region:'west',
        billing:'third-party',model:'other',capability:'image',network:'private-link'})){
        const result=check({[key]:value});
        assert.deepEqual(result.differs,[key]);
        assert.equal(result.state,'different-route');
        assert.equal(result.credentialsInherited||result.creditsVerified||result.automaticFallback||result.dispatch,false);
    }
    assert.equal(check({supported:false}).state,'unavailable');
    assert.equal(check({},at+60000).state,'unverified');
    assert.equal(check({endpoint:'https://test:secret@provider.com'}).state,'unverified');
    assert.equal(check({checkedAt:'2026-03-29'}).state,'unverified');
});

test('A ChatKit resume cannot reuse a customer, job, thread or trace from a different conversation',()=>{
    const bound={account:'a',project:'p',user:'u1',jobId:'job-1',threadId:'t'};
    const q={expected:bound,opened:{...bound},resumed:{...bound},trace:{...bound,traceId:'tr1'}};
    assert.equal(reviewChatKit(q).state,'bound-as-declared');
    assert.equal(reviewChatKit(q).grade,'unverified');
    for(const field of Object.keys(bound))for(const target of ['opened','resumed','trace']){
        const other={...q,[target]:{...q[target],[field]:'other'}};
        assert.equal(reviewChatKit(other).state,'review');
    }
    assert.equal(reviewChatKit({...q,trace:undefined}).traceBound,false);
});

test('An observed WebRTC pair distinguishes pre-negotiation, warmup, standard fallback and a missing first sound',()=>{
    const standard={device:'d1',network:'n1',client:'browser1',model:'gpt-live-1.2',input:'sampleA',format:'pcm',
        attempt:'a',session:'sa',startedMs:10,firstAudioMs:510,endMs:60510,dropouts:3,features:[]};
    const variant={...standard,attempt:'b',session:'sb',startedMs:61000,firstAudioMs:61400,endMs:91400,dropouts:1,features:['negotiated-channel']};
    const fallback={...standard,attempt:'c',session:'sc',startedMs:92000,firstAudioMs:92700,endMs:152700,after:'b'};
    const check=(overrides={},back=fallback)=>compareWebRTC({standard,variant:{...variant,...overrides},fallback:back});
    assert.equal(check().deltaFirstAudioMs,-100);
    assert.equal(check().deltaDropoutsPerMinute,-1);
    assert.equal(check().variant.reportedFullWarp,false);
    assert.equal(check({features:['dtls13','sped','snap','negotiated-channel']}).variant.reportedFullWarp,true);
    assert.equal(check().sameDeviceReturn,'reported');
    for(const patch of [{network:'other'},{device:'other'},{client:'x'},{attempt:'a'},{session:'sa'},{endMs:1},{input:'sampleB'},
        {features:['other']},{dropouts:-1}])assert.equal(check(patch).state,'incomparable');
    for(const patch of [{after:'a'},{session:'sb'},{device:'other'},{startedMs:61300},{features:['snap']}]){
        assert.equal(check({},{...fallback,...patch}).sameDeviceReturn,'unverified');
    }
    const quiet=check({firstAudioMs:null,dropouts:null});
    assert.equal(quiet.sameDeviceReturn,'reported');
    assert.equal(quiet.deltaFirstAudioMs,null);
    assert.equal(quiet.state,'review');
});

test('All adjacent client reviews are discoverable without authority to invoke the client',()=>{
    for(const [query,id] of [['codex exec jsonl','codex.review'],['compare provider scope','provider.review'],
        ['WARP','webrtc.compare'],['chatkit','chatkit.review']]){
        const entry=discover(query,1,true).matches[0];
        assert.equal(entry?.action,id);
        assert.equal(entry.kind,'local');
        assert.equal(entry.usesNetwork||entry.startsRemoteWork||entry.mutatesRemoteState,false);
    }
});
