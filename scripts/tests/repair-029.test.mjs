import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readdir, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildClient, runInvocation, transcriptMatches, operationCatalog} from '../openai-agents.mjs';
import {estimateWork, discover, benchmark} from '../openai-workbench.mjs';
import {responseIssues} from '../openai-batch-recovery.mjs';
import {trackResponseContent} from '../openai-stream-integrity.mjs';
import {applyHostInventory,annotateVersions} from '../update/inventory.mjs';
import {cacheOf,refresh,status} from '../update/cli.mjs';
import {lifecycle, outcomePolicy, outcomeTracker, observeResponse} from '../openai-observations.mjs';

const root=fileURLToPath(new URL('../agents-sdk/',import.meta.url));
const model='gpt-6.3-astra';

async function exercise(invocation,data,Socket){
    const original=process.exitCode, sent=[], lines=[];
    const sdk=await buildClient('test-fixture',root,async (url,options)=>{
        sent.push({path:new URL(url).pathname,headers:new Headers(options.headers)});
        return data instanceof Response?data:Response.json(data);
    },'admin-fixture');
    if(Socket) sdk.WebSocketTransport=Socket;
    try{
        process.exitCode=0;
        await runInvocation(sdk,invocation,x=>lines.push(structuredClone(x)));
        return {sent,code:process.exitCode,last:lines.at(-1),lines};
    }finally{process.exitCode=original;}
}

test('retired prompt and incompatible reasoning never reach either dispatch path',async ()=>{
    const persistent={deadline:'24h'};
    const ok={model,input:'a',tools:[{type:'clock'}],reasoning:{experimental:{persistent}}};
    assert.deepEqual(responseIssues(ok),[]);
    assert.ok(responseIssues(ok,true).includes('reasoning.experimental.persistent'));
    for(const override of [{prompt:{id:'pmpt_demo'}},{tools:[]},{service_tier:'ultrafast'},
        {reasoning:{...ok.reasoning,effort:'max'}},{conversation:'c',previous_response_id:'r'},
        {background:true,background_options:{completion_window:'8h'},service_tier:'fast'}]){
        const request={...ok,...override};
        assert.ok(responseIssues(request).length);
        const result=await exercise({action:'responses.create',request},{});
        assert.equal(result.sent.length,0);
        assert.equal(result.last.stage,'preflight');
    }
    const agent=await exercise({action:'sessions.create',request:{agent:{model,service_tier:'ultrafast'}}},{});
    assert.equal(agent.sent.length,0);
});

test('Astra pricing applies long rates to the whole request and never stacks automatic discounts',()=>{
    const pricing={model,mode:'standard',currency:'USD',source:'https://developers.openai.com/api/docs/pricing',
        checkedAt:new Date(Date.now()-10000).toISOString(),validUntil:new Date(Date.now()+3600000).toISOString(),
        perMillion:{input:8,output:40,cachedInput:0.4,cacheWrite30m:10,cacheWrite12h:20},
        longPerMillion:{input:16,output:60,cachedInput:0.8,cacheWrite30m:20,cacheWrite12h:40}};
    const plan=(input_tokens,overrides={})=>estimateWork({model,pricing,mode:'standard',
        forecast:{input_tokens,output_tokens:10000,cached_input_tokens:200000},...overrides});
    const window={background:true,background_options:{completion_window:'8h'}};
    assert.equal(plan(271999).estimatedTokenCost,1.055992);
    assert.equal(plan(272000).estimatedTokenCost,1.056);
    assert.equal(plan(272001).estimatedTokenCost,1.912016);
    assert.equal(plan(272000,{...window,service_tier:'default'}).estimatedTokenCost,0.6336);
    assert.equal(plan(272000,window).estimatedTokenCost,null);
    assert.equal(plan(272000,{...window,service_tier:'auto'}).estimatedTokenCost,null);
    assert.throws(()=>plan(1,{forecast:{input_tokens:2,inputTokens:1}}),/Conflicting/);
    assert.ok(plan(100,{capacity:{strange:1}}).unusedFields.includes('capacity.strange'));
});

test('a session goal needs a verdict for the correct turn and iteration even after retries',()=>{
    const goal={model,input:'Check output',max_iterations:2};
    const set=o=>outcomePolicy([{type:'agent.session.input.set_outcome',outcome:o}]);
    for(const max_iterations of [0,11,1.5,'1']) assert.throws(()=>set({...goal,max_iterations}));
    const tracker=outcomeTracker(set(goal)), receipt={};
    const observe=(evt,terminal=false)=>tracker.observe({session_id:'s',...evt},'s',terminal,receipt);
    const turn=t=>observe({type:'agent.session.turn.completed',turn_id:t},true);
    const verdict=(id,turn_id,iteration,verdict)=>({type:'agent.session.outcome.evaluation.completed',turn_id,
        evaluation:{id,session_id:'s',outcome_id:'g',iteration,turn_id,status:'completed',verdict}});
    observe({type:'agent.session.outcome.set',outcome_id:'g'});
    assert.equal(turn('a'),undefined);
    assert.throws(()=>observe(verdict('e','b',1,'pass')));
    assert.equal(observe(verdict('e','a',1,'needs_revision')),undefined);
    assert.equal(receipt.evaluation.state,'needs_revision');
    assert.equal(turn('b'),undefined);
    assert.throws(()=>observe(verdict('e','a',1,'pass')));
    assert.equal(observe(verdict('f','b',2,'pass')),'pass');
    assert.equal(receipt.evaluation.artifactVerified,false);
});

test('outcome recovery binds SDK list and detail to the requested parent',async ()=>{
    const row={id:'oe_1',session_id:'sess_a',outcome_id:'outc_a',turn_id:'turn_a',iteration:1,status:'completed',verdict:'pass'};
    for(const list of [true,false]){
        const action='sessions.outcomeevaluations.'+(list?'list':'retrieve');
        const args={action,id:list?row.outcome_id:row.id,request:{session_id:row.session_id,...list?{}:{outcome_id:row.outcome_id}}};
        const run=r=>exercise(args,list?{object:'list',data:[r],has_more:false,first_id:r.id,last_id:r.id}:r);
        const ok=await run(row);
        assert.equal(ok.code,0,JSON.stringify(ok.last));
        assert.equal(ok.last.receipt.evaluations[0].state,'pass');
        assert.equal((await run({...row,session_id:'sess_b'})).code,1);
    }
});

test('usage endpoints accept their own units and reject a foreign metric and negative counts',async ()=>{
    const examples={audio_speeches:{characters:10,num_model_requests:1},audio_transcriptions:{seconds:0.25,num_model_requests:1},
        code_interpreter_sessions:{num_sessions:1},decisions:{input_tokens:8,output_tokens:3,num_model_requests:1},
        embeddings:{input_tokens:6,num_model_requests:1},file_search_calls:{num_requests:1},images:{images:2,num_model_requests:1},
        moderations:{input_tokens:7,num_model_requests:2},vector_stores:{usage_bytes:100},web_search_calls:{num_model_requests:1,num_requests:4}};
    for(const [path,fields] of Object.entries(examples)){
        const action='admin.usage.'+path;
        const row={object:'organization.usage.'+path.replace('_search_calls','_searches')+'.result',...fields};
        const run=r=>exercise({action,request:{start_time:1,end_time:10}},{object:'page',has_more:false,
            data:[{object:'bucket',start_time:1,end_time:10,results:[r]}]});
        const ok=await run(row);
        assert.equal(ok.code,0,JSON.stringify(ok.last));
        assert.equal(ok.sent[0].headers.get('authorization'),'Bearer admin-fixture');
        assert.equal((await run({...row,object:'organization.costs.result'})).code,1);
        assert.equal((await run({...row,[Object.keys(fields)[0]]:-1})).code,1);
    }
});

test('reasoning summary and creation time cannot change behind a completed stream',()=>{
    const original={status:'completed',created_at:7,output:[{type:'reasoning',id:'r',summary:[{type:'summary_text',text:'Čau'}]}]};
    for(const changed of ['time','summary','unchanged']){
        const tracker=trackResponseContent();
        tracker.observe({type:'response.created',response:{created_at:7}});
        tracker.observe({type:'response.reasoning_summary_text.done',output_index:0,summary_index:0,item_id:'r',text:'Čau'});
        const final=structuredClone(original);
        if(changed==='time') final.created_at++;
        if(changed==='summary') final.output[0].summary[0].text='Čau!';
        assert.equal(tracker.verify(final).state==='mismatch',changed!=='unchanged');
    }
    assert.equal(transcriptMatches('20 MB','20 Mb'),false);
});

test('lifecycle and tool evidence preserve the boundary between absent and confirmed',()=>{
    const at=Date.parse('2026-12-31T23:59:59Z');
    assert.equal(lifecycle({id:model},at).state,'unknown');
    assert.equal(lifecycle({id:model,shutdown_date:null},at).state,'no-date-announced');
    const dated={id:model,shutdown_date:'2027-01-01'};
    assert.equal(lifecycle(dated,at).state,'scheduled');
    assert.equal(lifecycle(dated,at+1000).state,'date-reached');
    assert.equal(lifecycle({...dated,shutdown_date:'2027-02-29'},at).state,'invalid-date');
    const plan={model,mode:'standard',forecast:{inputTokens:1,outputTokens:1},modelObservation:dated};
    assert.equal(estimateWork({...plan,expectedFinish:'2026-12-31T23:00:00-02:00'}).modelLifecycle.overlapsShutdownDate,true);
    assert.equal(estimateWork({...plan,expectedFinish:'2027-01-01T00:30:00+02:00'}).modelLifecycle.overlapsShutdownDate,false);
    assert.equal(estimateWork({...plan,model:'other'}).modelLifecycle.state,'different-model');
    const receipt={};
    observeResponse(receipt,{output:[{type:'clock_call_output',call_id:'absent',output:'2026-12-31T23:59:59Z'}]}, {});
    assert.equal(receipt.toolEvidence.state,'review');
    assert.equal(receipt.toolEvidence.fullVideoCoverage,false);
    assert.deepEqual(discover('never realtime.speech').matches,[]);
    assert.equal(operationCatalog()['audio.speech.create'].replacement,'realtime.speech');
});

test('Realtime speech publishes only complete audio from the matching response',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'legatus-řeč-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    for(const mode of ['failed','other','replayed','dropped','early-voice','late-voice','both-voice','late-model',
        'bound','bad-item','bad-mode','array-like','error','late-expiry','wav','matching','ok','meters','meter-change','snapshot-swap']){
        const outputFile=join(dir,mode+(mode==='wav'?'.wav':'.pcm')), sent=[];
        const request={model:'gpt-realtime-2.1-mini',voice:'marin',input:'Řeč 日本語'};
        class Socket extends EventTarget{
            constructor(){
                super();
                setImmediate(()=>this.frame('session.created',{session:{model:request.model,id:'s',...(mode==='late-expiry'?{expires_at:1}:{})}}));
            }
            close(){}
            frame(type,body){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type,event_id:'e_'+type.replaceAll('.','_'),...body})}));}
            send(text){
                sent.push(JSON.parse(text));
                const response={id:'r',audio:{output:{format:{type:'audio/pcm',rate:24000}}}};
                const link={response_id:mode==='other'?'other':'r',item_id:'i',output_index:0,content_index:0};
                const first=structuredClone(response);
                if(mode==='snapshot-swap'){
                    first.model=request.model+'-2026-10-01';
                    response.model=request.model+'-2026-11-02';
                }
                if(mode==='early-voice'||mode==='both-voice')first.audio.output.voice='ash';
                if(mode==='matching')first.audio.output.voice=request.voice;
                this.frame('response.created',{response:first});
                if(mode==='bad-item')this.frame('response.output_item.added',{response_id:'r',output_index:0,item:{id:'another',type:'message'}});
                if(mode==='matching')this.frame('response.output_item.added',{response_id:'r',output_index:0,item:{id:'i',type:'message'}});
                this.frame('response.output_audio.delta',{...link,delta:'AQI='});
                if(mode==='replayed')this.frame('response.output_audio.delta',{...link,delta:'AQI='});
                this.frame('response.output_audio.done',link);
                if(mode==='dropped')return this.dispatchEvent(new Event('close'));
                if(mode==='late-voice'||mode==='both-voice')response.audio.output.voice='cedar';
                if(mode==='matching')response.audio.output.voice=request.voice;
                if(mode==='late-model')response.model='other';
                if(mode==='bound')response.conversation_id='conv_actual';
                if(mode==='error')response.error={code:'bad'};
                if(mode==='bad-mode')response.output_modalities=['text'];
                if(mode==='meters'||mode==='meter-change')response.usage={
                    input_tokens:6,output_tokens:8,total_tokens:14,
                    input_token_details:{cached_tokens:2,text_tokens:6,cached_tokens_details:{text_tokens:2}},
                    output_token_details:{text_tokens:2,audio_tokens:mode==='meters'?6:7,extra:'private-content'}};
                const item={id:'i',status:'completed',type:'message',role:'assistant',content:[{type:'output_audio'}]};
                this.frame('response.done',{response:{...response,status:mode==='failed'?'failed':'completed',
                    output:mode==='array-like'?{0:item,length:1}:[item]}});
            }
        }
        const result=await exercise({action:'realtime.speech',request,outputFile},null,Socket);
        assert.equal(sent.length,mode==='late-expiry'?0:1,JSON.stringify(result.last));
        if(sent.length){
            assert.equal(sent[0].response.input[0].content[0].text,request.input);
            assert.equal(sent[0].response.audio.output.voice,request.voice);
            assert.equal(sent[0].response.conversation,'none');
        }
        const accepted=['ok','matching','wav','meters'].includes(mode);
        assert.equal(result.code,accepted?0:1,mode+' '+JSON.stringify(result.last));
        if(mode.endsWith('-voice'))assert.equal(result.last.receipt.speechSettings.issue,'voice-mismatch');
        if(mode==='bound')assert.equal(result.last.receipt.speechSettings.issue,'conversation-conflict');
        if(mode==='snapshot-swap')assert.equal(result.last.receipt.speechSettings.issue,'model-mismatch');
        if(accepted||mode==='meter-change'){
            const {speechSettings:{reported},speechUsageVerification:meter}=result.last.receipt;
            assert.deepEqual([reported.sessionId,reported.sessionModel,reported.itemId],['s',request.model,'i']);
            if(mode==='meter-change'||mode==='meters'){
                assert.equal(meter.usage.total_tokens,14);
                assert.equal(meter.usage.input_token_details.cached_tokens_details.text_tokens,2);
                assert.equal(meter.chargeVerified,false);
                assert.doesNotMatch(JSON.stringify(result.last.receipt),/private-content/);
                assert.equal(meter.state,mode==='meters'?'verified':'unverified');
                if(mode==='meter-change'){
                    assert.equal(meter.reason,'output-token-overflow');
                    assert.equal(result.last.receipt.nextStep,'review');
                }
            }else assert.equal(meter.state,'not-reported');
            assert.equal(result.last.receipt.speechSettings.reported.voice,mode==='matching'?'matching':'not-reported');
            assert.equal(result.last.data.verbatimVerified,false);
            const file=await readFile(outputFile);
            if(mode==='wav'){
                assert.equal(result.last.data.format,'wav');
                assert.equal(file.toString('ascii',0,4),'RIFF');
                assert.equal(file.readUInt32LE(4),file.length-8);
                assert.equal(file.readUInt32LE(24),24000);
                assert.equal(file.readUInt32LE(40),2);
                assert.deepEqual([...file.subarray(44)],[1,2]);
            }else assert.deepEqual([...file],[1,2]);
            await rm(outputFile);
        } else assert.deepEqual(await readdir(dir),[]);
    }
});

test('discovery distinguishes a veto on another read from a veto on the only action',()=>{
    for(const text of ['vynechej files.list','stop before models.list','files.list nikoliv','do not use files.delete?',
        'nikdy files.list, pouze files.list','do not files.list, do not files.delete','bez files.list','files.list nikoli']){
        assert.deepEqual(discover(text).matches,[],text);
    }
    const question=discover('files.delete?');
    assert.equal(question.matches[0]?.action,'files.delete');
    assert.equal(question.matches[0].documentationOnly,true);
    assert.equal(question.matches[0].example,undefined);
    assert.equal(question.authorized,false);
    assert.deepEqual(discover('files.delete?',5,{readOnly:true}).matches,[]);
    for(const text of ['models.list, ne models.retrieve','do not models.retrieve, just models.list']){
        assert.deepEqual(discover(text).matches.map(m=>m.action),['models.list'],text);
    }
    for(const text of ['list all conversations','list all responses','bez nahrávání souborů','ukonči konverzaci']){
        assert.deepEqual(discover(text).matches,[],text);
    }
    for(const [text,op] of [['vypíš súbory','files.list'],['přečti výsledek úlohy','result.read'],['odhadni cenu','estimate'],
        ['naplánuj opakování dávky','batch.plan'],['list all session items','sessions.items.list'],
        ['list all results','result.list'],['vymaž nahraný soubor','files.delete']]){
        assert.equal(discover(text).matches[0]?.action,op,text);
    }
    assert.equal(operationCatalog()['realtime.speech'].startsRemoteWork,true);
    const cases=[{id:'one',expected:['A']}];
    for(const ref of ['unsupported assertion','N / A','žádné důkazy','None.','未確認','pending','result.md#L28']){
        const findings=[{title:'Zjištění',status:'observed',evidence:[ref],uncertainty:'',id:'A'}];
        const runs=[{profile:'α',caseId:'one',report:{findings}}];
        assert.equal(benchmark({cases,runs}).samples[0].accepted,ref.includes('#')?1:0,ref);
    }
});

test('dependency cache preserves a healthy offer across partial failures and raw host versions',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'legatus-versions-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const ctx={stateDir:dir,root:dir,local:'0.3.9',managed:null,ownership:'git'};
    const now=Date.now();
    for(const latest of ['1.3.8','v1.3.8','1.3.8+codex','1.3.8-beta.2']){
        const snapshot={observedAt:new Date(now).toISOString(),components:[{name:'OpenAI Plugin Eval',present:true,installed:'1.2.3',latest}]};
        const inventory=async()=>{
            const rows=[{name:'npm',installed:'11.0.0',latest:'11.0.1'},{name:'OpenAI Plugin Eval'},
                {name:'tiktoken',installed:'0.3.2',diagnostic:'incomplete'}];
            applyHostInventory(rows,snapshot,join(dir,'inventory.json'),now);
            return rows.map(annotateVersions);
        };
        const before=await refresh(ctx,{scope:'dependencies',force:true,inventory,now});
        const after=await cacheOf(ctx);
        assert.equal(after.cacheDiagnostic,undefined);
        for(const cache of [before,after]){
            const state=await status(ctx,cache);
            assert.ok(state.dependenciesError.includes('tiktoken'));
            assert.ok(state.notifications.some(item=>item.name==='npm'));
            if(latest.includes('beta')) assert.ok(!state.notifications.some(item=>item.name==='OpenAI Plugin Eval'));
        }
    }
});

test('environment prewarm carries an idempotency header and input fingerprint but no isolation guarantee',async ()=>{
    const run=environment=>exercise({action:'environments.create',request:{environment},idempotencyKey:'idem_demo'},
        {object:'agent.environment',id:'ccarenv_test',status:'ready'});
    const args={type:'openai_hosted'};
    const ok=await run(args);
    assert.equal(ok.code,0,JSON.stringify(ok.last));
    assert.equal(ok.sent[0].headers.get('idempotency-key'),'idem_demo');
    assert.equal(ok.last.receipt.environmentState.isolationVerified,false);
    assert.match(ok.last.receipt.requestSha256,/^[a-f0-9]{64}$/);
    assert.notEqual((await run({...args,metadata:{tag:'b'}})).last.receipt.requestSha256,ok.last.receipt.requestSha256);
});

test('schema assertions distinguish structural mismatches from unresolved keywords and refusal',()=>{
    const schema={type:'object',properties:{ok:{type:'boolean'}},required:['ok'],additionalProperties:false};
    const run=(text,extra={})=>{
        const receipt={};
        const content=[text===null?{type:'refusal'}:{type:'output_text',text}];
        observeResponse(receipt,{status:'completed',output:[{type:'message',content}]},
            {text:{format:{type:'json_schema',strict:true,schema:{...schema,...extra}}}});
        return receipt.schemaVerification.state;
    };
    assert.equal(run('{"ok":true}'),'matches-checked-subset');
    assert.equal(run('{"ok":"true"}'),'mismatch');
    assert.equal(run('{"ok":true}',{anyOf:[]}),'unsupported');
    assert.equal(run(null),'refused');
    assert.equal(run('{"ok":true,"ok":false}'),'invalid-or-unverified-json');
});

test('transcript comparison preserves case of measured quantities across SI prefixes and scripts',()=>{
    for(const symbol of ['Ω','N','eV','bar','V','Wh','Hz','Pa','C','F','Wb','H','K','Bq','Sv','Gy','T']){
        for(const n of ['1 ','٢ ','3.5'])assert.equal(transcriptMatches(n+'m'+symbol,n+'M'+symbol),false,n+symbol);
    }
    assert.equal(transcriptMatches('Žlutý   ČAS.', 'žlutý čas'.normalize('NFD')),true);
    assert.equal(transcriptMatches('1   mΩ', '1 mΩ'),true);
});
