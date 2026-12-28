import test from 'node:test';
import assert from 'node:assert/strict';
import {liveMeter,liveChoices,gainEvidence,checkMediaOptions,liveDelegations} from '../openai-live-video.mjs';
import {estimateAudio} from '../openai-local-previews.mjs';
import {observeResponse} from '../openai-observations.mjs';
import {runInvocation} from '../openai-agents.mjs';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const sid='live_counter';
const complete={seconds:5,active_seconds:4,paused_seconds:1,video_seconds:2};
test('Live duration is cumulative and separate from overlapping video and billing',()=>{
    for(const usage of [{seconds:0},{seconds:2},complete]){
        const counter=liveMeter();
        counter.observe(sid,{seconds:0});
        assert.equal(counter.result().state,'unverified');
        counter.observe(sid,usage,{final:true});
        const proof=counter.result();
        assert.equal(proof.state,'verified');
        assert.equal(proof.billing,'unverified');
        assert.deepEqual(proof.counters,usage);
        assert.equal(proof.video,usage===complete?'reported':'unknown');
    }
    for(const key of Object.keys(complete))for(const value of [-1,0.5,'3',null,Number.MAX_SAFE_INTEGER+1]){
        const m=liveMeter();
        m.observe(sid,{...complete,[key]:value},{final:true});
        assert.equal(m.result().state,'invalid');
    }
    for(const prior of [{seconds:6},{seconds:4,video_seconds:3},{seconds:4,paused_seconds:2}]){
        const m=liveMeter();
        m.observe(sid,prior);
        m.observe(sid,complete,{final:true});
        assert.equal(m.result().state,'invalid');
        const unordered=liveMeter();
        unordered.observe(sid,prior,{ordered:false});
        unordered.observe(sid,complete,{final:true});
        assert.equal(unordered.result().state,'unverified');
    }
    const m=liveMeter();
    m.observe(sid,complete);
    m.observe('live_foreign',complete,{final:true});
    assert.equal(m.result().state,'invalid');
});

test('Live preflight and active peer confirm start-only gain and do not infer loudness',()=>{
    const choice=gain_db=>({audio:{output:{gain_db}}});
    for(const db of [-12,0,1.25,12]){
        checkMediaOptions(choice(db));
        assert.deepEqual(liveChoices(choice(db),choice(db)),[]);
        assert.equal(gainEvidence(choice(db),choice(db)).measured,false);
        assert.equal(gainEvidence(choice(db),{}).state,'unconfirmed');
        assert.deepEqual(liveChoices(choice(db),choice(db===0?1:0),true),['gain_db-mismatch']);
    }
    for(const db of [-13,12.01,null,'1',NaN])assert.throws(()=>checkMediaOptions(choice(db)));
    assert.equal(gainEvidence({},{}).state,'default');
});

test('bad cumulative duration preserves received audio with no second start and no fabricated bill',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'legatus-📡 '));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const inputFile=join(dir,'in.pcm');
    await writeFile(inputFile,Buffer.alloc(960));
    for(const [name,usage,db,prior] of [['sum',{...complete,seconds:4},-4],['decrease',{seconds:1},-4,2],
        ['changed',complete,5],['noEcho',complete,undefined],['unknown',{seconds:1},-4]]){
        let attempts=0,frames=0;
        class Socket extends EventTarget{
            readyState=1;
            bufferedAmount=0;
            constructor(){super();attempts++;queueMicrotask(()=>this.dispatchEvent(new Event('open')));}
            tell(body){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(body)}));}
            send(text){
                const q=JSON.parse(text);
                if(q.type==='session.start'){
                    q.session.audio.output.gain_db=db;
                    this.tell({type:'session.started',session:{...q.session,id:sid}});
                }
                if(q.type==='session.input_audio.append' && !frames++){
                    this.tell({type:'session.output_audio.delta',delta:'AQI='});
                }
                if(q.type==='session.close'){
                    if(prior)this.tell({type:'session.usage.updated',usage:{seconds:prior}});
                    this.tell({type:'session.closed',session:{id:sid},reason:'close_requested',usage});
                }
            }
            close(){}
        }
        const outputFile=join(dir,name+'.pcm'),rows=[],save=process.exitCode;
        const session={model:'gpt-live-1.2',store:false,audio:{format:{type:'audio/pcm',rate:16000},output:{gain_db:-4}}};
        try{
            process.exitCode=0;
            await runInvocation({live:{create(){}},apiKey:'local',WebSocketTransport:Socket},
                {action:'live.audio',request:{session,listen_seconds:1},inputFile,outputFile,timeoutSeconds:4},r=>rows.push(r));
            const {receipt:r}=rows.at(-1);
            assert.equal(attempts,1);
            if(name==='changed'){
                assert.equal(frames,0); assert.equal(process.exitCode,1);
                assert.ok(r.liveConfiguration.problems.includes('gain_db-mismatch'));
                continue;
            }
            assert.deepEqual([...await readFile(outputFile)],[1,2]);
            if(name==='sum'||name==='decrease'){
                assert.equal(process.exitCode,1);assert.equal(r.liveUsageVerification,'invalid');
                assert.equal(r.liveUsageSeconds,undefined);
            }else{
                assert.equal(r.liveUsageVerification,'verified');
                assert.equal(process.exitCode,0);
                if(name==='noEcho')assert.equal(r.liveConfiguration.gainDb.state,'unconfirmed');
                else assert.equal(r.liveMeter.video,'unknown');
            }
        }finally{process.exitCode=save;}
    }
});

test('audio evidence binds nested response IDs and never infers source content from token counts',()=>{
    const model='gpt-6.3-astra',r={id:'resp_a',object:'response',model,status:'completed',output:[],
        usage:{input_tokens:16,input_tokens_details:{audio_tokens:10}}};
    const request={input:[{role:'user',content:[{type:'input_audio',file_id:'file-a'}]}]};
    const observed={};
    observeResponse(observed,r,request);
    assert.equal(observed.inputAudio.tokens,10);
    assert.equal(observed.inputAudio.contentVerified,false);
    const test={response:r,model,clips:[{durationMs:1100,source:'file',sourceBytes:40,decodedBytes:36000}]};
    assert.equal(estimateAudio({...test,expectedId:r.id}).observation.deltaFromApproximateContext,-1);
    assert.equal(estimateAudio({...test,expectedId:'resp_other'}).observation.state,'unverified');
    for(const [target,allow,state] of [[r.id,true,'observed'],[r.id,false,'review'],['resp_other',true,'review']]){
        const d=liveDelegations({delegation:{type:'responses',responses:{model,include_input_audio:allow}}});
        d.observe({type:'session.delegation.created',delegation:{type:'delegation',id:'d',target:'responses',response_id:target}});
        d.observe({type:'response.event',delegation_id:'d',event:{type:'response.completed',response:r}});
        assert.equal(d.result().state,state);
        assert.equal(d.result().sourceContentVerified,false);
    }
});
