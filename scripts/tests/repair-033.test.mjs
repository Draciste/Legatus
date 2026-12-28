import { integrationSkip, requireJobPage } from '../test-qualification.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { buildClient, runInvocation } from '../openai-agents.mjs';
import { discover,estimateWork } from '../openai-workbench.mjs';
import { prepareAgent,reviewEvents,reviewCosts,reviewRecipes,reviewWebhook } from '../openai-review.mjs';
import { fundingReview } from '../openai-funding.mjs';

const model='gpt-6.3-astra', sample={model,input:'Příliš žluťoučký kůň. 中国 🦉'};
const ack={object:'response',id:'resp_job',status:'queued',background:true,store:true,model,output:[]};
async function wire(action,request,response,extra={}) {
    const sent=[],lines=[];
    const client=await buildClient('test',new URL('../agents-sdk/',import.meta.url),async(url,opt)=>{
        sent.push({url:new URL(url),body:typeof opt.body==='string'?JSON.parse(opt.body):opt.body});
        return typeof response==='function'?response():Response.json(response);
    },'admin-test');
    const before=process.exitCode;
    try{
        process.exitCode=0;
        await runInvocation(client,{action,request,timeoutSeconds:10,...extra},x=>lines.push(structuredClone(x)));
        return {...lines.at(-1),sent,exit:process.exitCode};
    }finally{process.exitCode=before;}
}
function plan(m=model,n=272000,mode='standard'){
    return {model:m,mode,forecast:{input_tokens:n,cached_input_tokens:10000,output_tokens:10000},
        pricing:{model:m,mode,currency:'USD',source:'fixture',checkedAt:new Date(Date.now()-1000).toISOString(),
            validUntil:new Date(Date.now()+3600000).toISOString(),
            perMillion:{input:1,cachedInput:0.1,output:3},longPerMillion:{input:2,cachedInput:0.5,output:6}}};
}
const price=p=>estimateWork(p).estimatedTokenCost;

test('rate boundary counts cached input and applies to each entire request separately',()=>{
    for(const suffix of ['6.3-astra','6.2-sol','6.2-astra','6.1-sol','6.1-terra','6-luna','6-sol','6-astra','5.6-sol','5.6-luna','5.6-terra']){
        const m='gpt-'+suffix,x=plan(m),y=plan(m,272001);
        assert.equal(price(x),0.293,m);
        assert.equal(price(y),0.589002,m);
        assert.equal(price({requests:[x,x]}),0.586);
        assert.equal(price({requests:[x,y]}),0.882002);
        delete y.pricing.longPerMillion;
        assert.equal(price(y),null);
        assert.equal(price({requests:[x,y]}),null);
    }
    const b=plan(model,272001,'batch');
    assert.equal(price(b),null);
    assert.equal(price({requests:[b]}),0.589002);
    assert.throws(()=>price({requests:[{...b,forecast:{...b.forecast,multi_step:true}}]}));
    const mismatch=plan();mismatch.pricing.currency='EUR';
    assert.equal(price({requests:[plan(),mismatch]}),null);
});

test('soonest and deferred windows distinguish dispatch, project defaults and actual tier',async()=>{
    for(const [completion_window,amount] of [['2h',0.2051],['8h',0.1758],['soonest',0.293]]){
        const p={...plan(),background:true,background_options:{completion_window}};
        for (const service_tier of ['auto',undefined])
            assert.equal(price({...p,service_tier}),completion_window==='soonest'?amount:null);
        assert.equal(price({...p,service_tier:'default'}),amount);
        const row=await wire('responses.create',{...sample,background:true,background_options:{completion_window},service_tier:'default'},
            {...ack,service_tier:'fast'});
        assert.deepEqual(row.sent[0].body.background_options,{completion_window});
        assert.equal(row.receipt.serviceTier.state,'mismatch');
        assert.equal(row.receipt.nextStep,'review');
    }
    const bad=await wire('responses.create',{...sample,background:true,background_options:{completion_window:'24h'}},ack);
    assert.equal(bad.sent.length,0);
    assert.equal(bad.stage,'preflight');
});

test('daily sharing checks eligibility, positive balance and UTC turnover together',()=>{
    const now=Date.parse('2026-01-02T00:00:10Z');
    const row={kind:'platform-balance',scopeId:'org',source:'billing',evidence:'observed',unit:'USD',remaining:8,
        available:true,checkedAt:'2026-01-02T00:00:09Z',validUntil:'2026-01-02T00:02:09Z'};
    const daily={...row,kind:'daily-sharing',scopeId:'p',modelGroup:'group',unit:'tokens'};
    const review=(observations,sharingEligible=true,estimatedAmount=5)=>fundingReview({workload:'platform',
        scope:{organization:'org',project:'p'},modelGroup:'group',unit:'tokens',estimatedAmount,observations,sharingEligible},now).dailyCoverage.state;
    assert.equal(review([daily]),'unknown');
    assert.equal(review([daily,row],false),'unknown');
    assert.equal(review([daily,row]),'estimated-fit');
    assert.equal(review([daily,row],true,9),'exceeds-allowance');
    assert.equal(review([{...daily,dataAsOf:'2026-01-02T00:59:59+01:00'},row]),'unknown');
});

test('SDK Batch wait respects provider veto and preserves status if the body stalls',async()=>{
    for(const status of [429,503,408]){
        const row=await wire('batches.wait',{},()=>Response.json({error:{code:'rate_limit_exceeded'}},
            {status,headers:{'x-should-retry':'false','retry-after':'0'}}),{id:'batch_fixture'});
        assert.equal(row.sent.length,1);assert.equal(row.httpStatus,status);assert.notEqual(row.exit,0);
    }
    let cancelled=false;
    const slow=await wire('models.list',{},()=>new Response(new ReadableStream({cancel(){cancelled=true;}}),
        {status:500,headers:{'x-request-id':'req_fixture'}}),{timeoutSeconds:1});
    assert.equal(slow.localDeadlineReached,true);
    assert.equal(slow.receipt.timeoutPhase,'reading-error-body');
    assert.equal(slow.receipt.httpErrorObservation.status,500);
    assert.equal(slow.receipt.httpErrorObservation.headers['x-request-id'],'req_fixture');
    assert.equal(cancelled,true);
});

test('image edit uses explicit JSON retention for references and separates encrypted history',async()=>{
    const base={model:'gpt-image-2.6-sunburst',prompt:'Adjust the shadow.'};
    const image={...base,images:[{file_id:'file_fake'}]};
    const next={...base,previous_request_id:'req_example'};
    const edited={created:1798180000,data:[{b64_json:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}]};
    for(const req of [next,image,{...image,encrypted_edit_state:'fixture'},{...image,store:true}]) {
        const row=await wire('images.edit',req,edited);
        assert.equal(row.exit,0);
        assert.deepEqual(row.sent[0].body,{store:false,...req});
    }
    for(const extra of [next,{store:true},{n:2},{stream:true},{mask:{file_id:'file_mask'}}])
        assert.equal((await wire('images.edit',{...image,...extra,encrypted_edit_state:'fixture'},edited)).sent.length,0);
});

test('count conversion discloses omissions and rejects semantic loss or contradictory tools',async()=>{
    const count=q=>wire('responses.inputtokens',{...sample,...q},{object:'response.input_tokens',input_tokens:22},{countFromResponse:true});
    const simple=await count({max_tool_calls:2,store:false});
    assert.equal(simple.exit,0);
    assert.equal('max_tool_calls' in simple.sent[0].body,false);
    for(const key of ['storage_routing','context_management','image','moderation'])
        assert.equal((await count({[key]:{}})).sent.length,0);
    const ref={type:'function',name:'lookup'};
    for(const tools of [{replace:[],remove:[]},{add:[{reference:ref}],remove:[ref]},{add:[{definition:ref,reference:ref}]}]){
        const bad=await wire('responses.create',{model,input:[{type:'configuration_update',tools}]},ack);
        assert.equal(bad.stage,'preflight');assert.equal(bad.sent.length,0);
    }
});

test('Live 1.2 separates the SDP answer and the absence of media evidence',async()=>{
    const sdp='v=0\r\nm=audio 9 RTP/AVP 0 111\r\nm=video 9 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\n';
    const session={model:'gpt-live-1.2',speech_eagerness:'low',delegation:{type:'responses',responses:{model,include_input_audio:true}}};
    const request={session,transport:{type:'webrtc',sdp}};
    const answer={session:{...session,id:'live_demo'},transport:{type:'webrtc',sdp:sdp+'a=recvonly\r\n'}};
    const echo=await wire('live.create',request,{...answer,transport:request.transport});
    assert.ok(echo.receipt.liveConfiguration.problems.includes('echoed-offer'));
    for(const dcid of [0,4,65534]){
        const v=await wire('live.create',{...request,transport:{...request.transport,dcid}},answer);
        assert.equal(v.exit,0);
        assert.equal(v.receipt.liveConfiguration.requestedDcid,dcid);
        assert.equal(v.sent[0].body.transport.dcid,dcid);
        const other=await wire('live.create',{...request,transport:{...request.transport,dcid}},
            {...answer,transport:{...answer.transport,dcid:8}});
        assert.ok(other.receipt.liveConfiguration.problems.includes('dcid-mismatch'));
    }
    for(const dcid of [null,'4',-1,65535,1.3]){
        const v=await wire('live.create',{...request,transport:{...request.transport,dcid}},answer);
        assert.equal(v.sent.length,0);
    }
    const minimal=await wire('live.create',request,{...answer,session:{id:'live_demo'}});
    assert.equal(minimal.receipt.liveConfiguration.state,'unconfirmed');
    assert.equal(minimal.receipt.liveConfiguration.handshake,'session-id-only');
    assert.equal(minimal.receipt.nextStep,'verify-session-started');
    assert.equal(minimal.receipt.reviewConfiguration,true);
    const denied=await wire('live.create',request,{session:{id:'live_demo'},transport:{...answer.transport,sdp:sdp.replace('H264','VP8')}});
    assert.ok(denied.receipt.liveConfiguration.problems.includes('video-unconfirmed'));
    assert.equal(denied.receipt.nextStep,'review');
    const partial=await wire('live.create',request,{...answer,session:{id:'live_demo',model:session.model,speech_eagerness:'low'}});
    assert.equal(partial.receipt.liveConfiguration.state,'review');
    assert.ok(partial.receipt.liveConfiguration.problems.includes('include_input_audio-unverified'));
    const good=await wire('live.create',request,answer);
    assert.equal(good.receipt.liveConfiguration.state,'observed');
    assert.equal(good.receipt.liveConfiguration.mediaFlow,'unverified');
    for(const bad of [sdp.replace('video 9','video 0'),sdp.replace('H264','VP8'),sdp+'a=sendonly\r\n']){
        const row=await wire('live.create',request,{...answer,transport:{type:'webrtc',sdp:bad}});
        assert.ok(row.receipt.liveConfiguration.problems.includes('video-unconfirmed'));
    }
    const invalid=await wire('live.create',{...request,session:{...session,speech_eagerness:'always'}},answer);
    assert.equal(invalid.sent.length,0);
});

test('CI preparation binds a completed run to its attempt and checks the accepted agent',async()=>{
    const pinned={repository:'owner/repo',head:'a'.repeat(40),workflow:99,runId:4,attempt:2,completed:true};
    const plan={kind:'ci',...pinned,limitCents:25,readOnlyConfirmed:true,vaultId:'vault_1',observed:pinned};
    const ready=prepareAgent(plan);
    assert.equal(ready.scope,'matched');assert.equal(ready.dispatch,false);
    assert.equal(prepareAgent({...plan,attempt:3}).invocation,undefined);
    assert.throws(()=>prepareAgent({...plan,readOnlyConfirmed:false}));
    const accepted={object:'agent.session',id:'sess_fixture',status:'in_progress',environment:{type:'none'},agent:{id:'openai-ci-v1',model}};
    const invoke=body=>wire(ready.invocation.action,ready.invocation.request,body);
    assert.equal((await invoke(accepted)).receipt.agentConfiguration.state,'unverified');
    assert.equal((await invoke({...accepted,vault_ids:['vault_1']})).receipt.agentConfiguration.state,'matched');
    const other=await invoke({...accepted,agent:{...accepted.agent,id:'openai-code-review-v1'}});
    assert.equal(other.receipt.agentConfiguration.state,'mismatch');
    assert.equal(other.receipt.nextStep,'review');
    const pr={repository:pinned.repository,head:pinned.head,pull:3,baseTip:'b'.repeat(40),mergeBase:'c'.repeat(40),changedFiles:20};
    const review=prepareAgent({...pr,kind:'review',limitCents:10,readOnlyConfirmed:true,vaultId:'vault_1',observed:pr});
    assert.equal(review.invocation.request.agent_id,'openai-code-review-v1');
});

test('Agents cost reconciliation handles adjustments, listing gaps and changed organizations',async()=>{
    const startTime=Date.UTC(2026,11,18)/1000,endTime=startTime+2*86400,projectId='proj_a',organization='org_fixture';
    const group_by=['model_family','project_id','api_source','completion_window'];
    const page=async (i,value)=>{
        const start=startTime+i*86400;
        const result=await wire('admin.usage.costs',{start_time:startTime,end_time:endTime,project_ids:[projectId],
            group_by,api_source:'agents_api',...(i?{page:'page_2'}:{})},{object:'page',has_more:!i,next_page:i?null:'page_2',
            data:[{object:'bucket',start_time:start,end_time:start+86400,results:[{object:'organization.costs.result',project_id:projectId,
                amount:{value,currency:'usd'},list_amount:{value:i?0:0.6,currency:'usd'},model_family:'gpt-6',
                api_source:'agents_api',completion_window:'8h'}]}]});
        assert.equal(result.exit,0);
        return {organization,receipt:result.receipt,data:result.data};
    };
    const a=await page(0,0.3),b=await page(1,-0.1);
    const review=(...pages)=>reviewCosts({organization,projectId,startTime,endTime,pages});
    assert.equal(review(a).state,'unknown');
    assert.equal(review(a,b).amount,0.2);assert.equal(review(a,b).difference,0.4);
    assert.equal(review(a,b).remainingCredit,null);
    assert.throws(()=>review(a,a));
    assert.throws(()=>review(a,{...b,organization:'org_other'}));
    for(const change of [x=>x.receipt.headers['openai-organization']='org_other',x=>x.data.data[0].start_time--,
        x=>x.data.data[0].results[0].amount.currency='eur',x=>x.receipt.usageQuery.filters.other=true]){
        const bad=structuredClone(b);change(bad);
        assert.throws(()=>review(a,bad));
    }
    delete b.data.data[0].results[0].list_amount;
    assert.equal(review(a,b).listAmount,null);
    a.data.data[0].results=[];b.data.data[0].results=[];
    assert.equal(review(a,b).amount,null);
});

test('trace review keeps conflicting events separate from verified task success',()=>{
    const command={type:'item.completed',item:{type:'command_execution',id:'cmd_1',exit_code:1,status:'failed'}};
    const web={type:'item.completed',item:{type:'web_search',id:'search_1'}};
    const result=reviewEvents({events:[command,command,web]});
    assert.equal(result.commands,1);assert.equal(result.failed,1);assert.equal(result.webSearches,1);
    assert.equal(result.taskSuccess,'unverified');
    for(const extra of [{type:'shell.completed'},{type:'item.started',item:web.item},{...command,item:{...command.item,exit_code:0}},
        {type:'unknown'},null])assert.equal(reviewEvents({events:[command,web,extra]}).state,'review');
});

test('recipe dates distinguish exact names, uncertain snapshots and local time offsets',()=>{
    const recipes=[{id:'a',model:'tts-1'},{id:'b',model:'tts-1-hd-1106'},{id:'c',model:'gpt-5.4',region:'EU',projectTier:'fast'},
        {id:'d',model:'gpt-6.2-sol',service_tier:'ultrafast'},{id:'e',model:'tts-10',scope:'historical'}];
    const review=asOf=>reviewRecipes({recipes,asOf}).recipes;
    const rows=review('2027-01-06T00:01:00+01:00');
    assert.throws(()=>reviewRecipes({recipes:[recipes[1],recipes[1]]}));
    assert.equal(reviewRecipes({recipes:[{id:'audio',model:'gpt-4o-mini-audio'}]}).recipes[0].issues[0].alternative,'gpt-audio-1.5');
    assert.equal(rows[0].issues[0].timing,'scheduled');
    assert.equal(rows[1].issues[0].timing,'unknown');
    assert.equal(rows[2].issues.at(-1).code,'eu-fast');
    assert.equal(review('2027-03-01T07:59:59Z')[3].issues[0].timing,'scheduled');
    assert.equal(review('2027-03-01T08:00:00Z')[3].issues[0].timing,'date-reached');
    assert.equal(rows[4].state,'no-known-match');
    assert.throws(()=>review('2027-01-06T00:00:00'));
});

test('webhook review binds signed text and replay evidence to the intended resource',async()=>{
    assert.equal((await reviewWebhook({test:{status_code:503}})).delivered,false);
    assert.equal((await reviewWebhook({test:{status_code:204}})).processed,'unverified');
    const before=process.env.OPENAI_WEBHOOK_SECRET;
    const secret=Buffer.from('local-fixture'),expectedId='resp_1',delivery='wh_1';
    const payload=JSON.stringify({id:'evt_1',type:'response.completed',data:{id:expectedId}});
    const stamp=String(Math.floor(Date.now()/1000));
    const signature=createHmac('sha256',secret).update([delivery,stamp,payload].join('.')).digest('base64');
    const input={payload,seen:[],expectedId,headers:{'webhook-id':delivery,'webhook-timestamp':stamp,'webhook-signature':'v1,'+signature}};
    try{
        process.env.OPENAI_WEBHOOK_SECRET='whsec_'+secret.toString('base64');
        assert.equal((await reviewWebhook(input)).duplicate,false);
        for(const id of [delivery,'evt_1'])assert.equal((await reviewWebhook({...input,seen:[id]})).duplicate,true);
        await assert.rejects(reviewWebhook({...input,payload:payload+' '}));
        await assert.rejects(reviewWebhook({...input,expectedId:'resp_other'}));
    }finally{if(before==null)delete process.env.OPENAI_WEBHOOK_SECRET;else process.env.OPENAI_WEBHOOK_SECRET=before;}
});

test('discovery identifies tools by model, field and multilingual intent',()=>{
    for(const [query,target] of [['gpt-live-1.2','live.create'],['Přepis zvukového souboru','audio.transcriptions.create'],
        ['CI diagnosis agent','agent.prepare'],['GitHub pull request review','agent.prepare'],
        ['gpt-image-2.6-sunburst','models.retrieve'],['OpenAI Developers','funding'],
        ['responses tools configuration update','responses.create'],['list model permissions','admin.projects.modelpermissions.retrieve'],
        ['previous_request_id','images.edit'],['předchozí úprava previous_request_id','images.edit'],
        ['usage costs by model','admin.usage.costs'],['Diagnose failed GitHub Actions run','agent.prepare']])
        assert.equal(discover(query).matches[0]?.action,target,query);
    const listing=discover('webhook list',5,{readOnly:true}).matches;
    assert.deepEqual(listing.map(x=>x.action),['webhooks.list','admin.organization.webhooks.list']);
    assert.notEqual(listing[0].credential,listing[1].credential);
    assert.ok(listing.every(x=>!x.mutatesRemoteState&&!x.startsRemoteWork));
    assert.deepEqual(discover('do not list webhooks').matches,[]);
    assert.deepEqual(discover('run remote session',5,{readOnly:true}).matches,[]);
});


test('MCP task result reports local checkpoint scope and loses only the ephemeral ID on restart',
    {timeout:60000,skip:integrationSkip()},
    async()=>{
        const folder=await mkdtemp(join(tmpdir(),'legatus-úloha-'));
        const task={name:'list_jobs',arguments:{resourceId:'resp_job'},task:{}};
        async function session(version,fn){
            const proc=spawn(process.execPath,[fileURLToPath(new URL('../openai-workbench-mcp.mjs',import.meta.url)),folder,folder],
                {env:{...process.env,LEGATUS_UPDATE_MODE:'manual'},windowsHide:true,stdio:['pipe','pipe','inherit']});
            const reader=createInterface({input:proc.stdout})[Symbol.asyncIterator]();
            let id=0;
            async function send(method,params){
                proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n');
                for(;;){
                    const {value,done}=await reader.next();
                    assert.equal(done,false);
                    const msg=JSON.parse(value);
                    if(msg.id===id)return msg;
                }
            }
            try{
                const init=await send('initialize',{protocolVersion:version,clientInfo:{name:'fixture',version:'1'},capabilities:{}});
                await fn(send,init.result.capabilities);
            }finally{proc.stdin.end();proc.kill();}
        }
        try{
            const row=await wire('responses.create',{...sample,background:true},ack,{checkpointPath:join(folder,'úloha.json')});
            assert.equal(row.exit,0);let taskId;
            await session('2025-11-25',async(send,caps)=>{
                assert.ok(caps.tasks.requests.tools.call);
                const job=(await send('tools/call',task)).result.task;
                taskId=job.taskId;
                assert.equal(job.status,'working');
                const reply=await send('tasks/result',{taskId});
                assert.ok(reply.result && !reply.error, JSON.stringify(reply.error));
                const result=reply.result;
                assert.equal(result._meta['io.modelcontextprotocol/related-task'].taskId,taskId);
                const page=requireJobPage(result);
                assert.equal(page.jobs.length,1);
                assert.equal(page.jobs[0].next.id,'resp_job');
                assert.equal(page.remoteStatusVerified,false);
                assert.equal((await send('tasks/get',{taskId})).result.status,'completed');
            });
            await session('2025-11-25',async send=>{
                assert.equal((await send('tasks/get',{taskId})).error.code,-32602);
                const result=(await send('tools/call',{name:task.name,arguments:task.arguments})).result;
                assert.equal(requireJobPage(result).match,'checkpoint-found');
            });
            await session('2025-06-18',async(send,caps)=>{
                assert.equal(caps.tasks,undefined);
                assert.equal((await send('tools/call',task)).error.code,-32601);
            });
        }finally{await rm(folder,{recursive:true,force:true,maxRetries:4});}
    });

test('administrator settings and alert rules do not certify effective access or service health',async()=>{
    const id='proj_a';
    for (const [kind,value] of [
        ['modelpermissions',{object:'project.model_permissions',mode:'allow_list',model_ids:[model]}],
        ['watermark',{object:'project.text_watermarking',source:'organization_default',enabled_model_ids:[model]}],
        ['tier',{object:'project.service_tier_settings',default:'standard'}],
        ['retention',{object:'project.data_retention',type:'organization_default'}],
        ['keyexpiry',{object:'project.api_key_expiry_policy',max_expiry_seconds:3600}],
        ['hostedtoolpermissions',Object.fromEntries(['code_interpreter','file_search','image_generation','web_search','mcp'].map(k=>[k,{enabled:false}]))]
    ]){
        const read=v=>wire('admin.projects.'+kind+'.retrieve',{},v,{id});
        if(kind==='retention')assert.equal((await read({...value,type:'default'})).stage,'response-body');
        const row=await read({...value,project_id:id});
        assert.equal(row.exit,0,kind);
        assert.equal(row.receipt.projectSettings.effectiveAccess,'unverified');
        assert.equal((await read({...value,project_id:'proj_b'})).stage,'response-body');
        assert.equal((await read({})).stage,'response-body');
    }
    const org=await wire('admin.watermark.retrieve',{},{object:'organization.text_watermarking',enabled_model_ids:[model]});
    assert.equal(org.receipt.watermark.outputVerified,false);
    const rules={object:'page',has_more:false,next:null,data:[{object:'health.alert_rule',id:'rule_1'}]};
    assert.equal((await wire('admin.projects.health.rules.list',{},rules,{id})).receipt.healthRules.serviceHealth,'unknown');
    assert.equal((await wire('admin.health.rules.list',{page:'loop'},{...rules,has_more:true,next:'loop'})).stage,'response-body');
});

test('file indexing checks the parent, count totals and failed item pagination',async()=>{
    const id='vsfb_123',vector_store_id='vs_123';
    const batch={object:'vector_store.files_batch',id,vector_store_id,status:'completed',
        file_counts:{total:2,completed:1,failed:1,cancelled:0,in_progress:0}};
    const fetchBatch=value=>wire('vectorstores.batches.retrieve',{vector_store_id},value,{id});
    const result=await fetchBatch(batch);
    assert.deepEqual(result.receipt.indexing,{complete:false,failed:1,next:'vectorstores.batches.files'});
    assert.equal((await fetchBatch({...batch,vector_store_id:'vs_other'})).stage,'response-body');
    assert.equal((await fetchBatch({...batch,file_counts:{...batch.file_counts,total:1}})).stage,'response-body');
    const page={object:'list',has_more:true,last_id:'file_1',data:[{object:'vector_store.file',status:'failed',vector_store_id,id:'file_1'}]};
    const list=filter=>wire('vectorstores.batches.files',{filter,vector_store_id},page,{id});
    assert.equal((await list('failed')).exit,0);
    assert.equal((await list('completed')).stage,'response-body');
    const terminal=over=>wire('vectorstores.batches.files',{vector_store_id},{...page,has_more:false,...over},{id});
    const [row]=page.data;
    assert.equal((await terminal({first_id:row.id})).exit,0);
    for(const over of [{first_id:'other'},{last_id:'other'},{data:[row,{...row,status:'completed'}]},
        {data:[{...row,status:'unknown'}]},{data:[{...row,status:undefined}]}]){
        assert.equal((await terminal(over)).stage,'response-body');
    }
});

test('skill ZIP checks are local and do not publish partial or mismatched content',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'legatus-skill-'));
    const outputFile=join(dir,'bundle.zip'),id='2',skill_id='skill_123';
    const bytes=Buffer.from('UEsDBBQAAAAAAAAAIQADolGhBwAAAAcAAAAIAAAAU0tJTEwubWRFeGFtcGxlUEsBAhQAFAAAAAAAAAAhAAOiUaEHAAAABwAAAAgAAAAAAAAAAAAAAIABAAAAAFNLSUxMLm1kUEsFBgAAAAABAAEANgAAAC0AAAAAAA==','base64');
    const download=(archive,expected_sha256)=>wire('skills.versions.content.retrieve',{skill_id,expected_sha256},
        ()=>new Response(archive),{outputFile,id});
    try{
        for(const [archive,digest] of [[bytes.subarray(0,42),'63ca1274a00ebf580355b2ea82b144f5a6124299d020d3d995681a4e0924b8ba'],[bytes,'f'.repeat(64)]]){
            assert.notEqual((await download(archive,digest)).exit,0);
            await assert.rejects(readFile(outputFile),{code:'ENOENT'});
        }
        const ok=await download(bytes,'63ca1274a00ebf580355b2ea82b144f5a6124299d020d3d995681a4e0924b8ba');
        assert.equal(ok.exit,0);
        assert.equal(ok.sent[0].url.search,'');
        assert.equal(ok.receipt.skillBundle.comparison,'matched');
        assert.deepEqual(await readFile(outputFile),bytes);
    }finally{await rm(dir,{recursive:true,force:true,maxRetries:4});}
});

test('configuration changes distinguish a whole MCP server from two separate methods',async()=>{
    const ref={type:'mcp',server_label:'fixture'};
    const add=[{reference:{...ref,name:'lookup'}}];
    const invoke=remove=>wire('responses.create',{model,background:true,input:[{type:'configuration_update',tools:{add,remove}}]},ack);
    assert.equal((await invoke([ref])).sent.length,0);
    assert.equal((await invoke([{...ref,name:'other'}])).exit,0);
    const server={...ref,server_url:'https://example.org'};
    const row=await wire('responses.create',{...sample,tools:[server,{...server,server_url:'https://example.com'}]},ack);
    assert.equal(row.sent.length,0);
});

test('trace review keeps the original open when another activity claims its ID',()=>{
    const start=(type,id='a',extra={})=>({type:'item.started',item:{type,id,...extra}});
    const finish=e=>({...e,type:'item.completed',item:{...e.item,status:'completed',exit_code:0}});
    const cmd=start('command_execution','a',{command:'example',status:'in_progress'});
    const web=start('web_search','b',{call_id:'step1'});
    const note=start('agent_message','a',{text:''});
    const trace=(...events)=>reviewEvents({events});
    for (const [a,b] of [[cmd,start('web_search')],[note,cmd],[cmd,note],
        [cmd,start('command_execution','a',{command:'different'})],[web,start('web_search','b',{call_id:'other'})]]) {
        const swapped=trace(a,finish(b));
        assert.equal(swapped.state,'review');
        assert.equal(swapped.pending,1);
        assert.equal(swapped.commands+swapped.webSearches,0);
        assert.ok(swapped.issues.includes('activity-identity-conflict'));
        const restored=trace(a,finish(b),finish(a));
        assert.equal(restored.state,'review');
        assert.equal(restored.pending,0);
    }
    const progress=e=>({...e,type:'item.updated',item:{...e.item,aggregated_output:'一'}});
    const normal=trace(cmd,web,progress(cmd),finish(web),{...finish(cmd),item:{...finish(cmd).item,status:'failed',exit_code:3}});
    assert.deepEqual([normal.state,normal.commands,normal.failed,normal.webSearches,normal.pending],['counted',1,1,1,0]);
    assert.equal(trace(progress(cmd),finish(cmd)).state,'review');
    assert.equal(trace(cmd,progress(start('web_search')),finish(cmd)).state,'review');
    assert.equal(trace(note,{...finish(note),item:{...note.item,text:'done'}}).state,'counted');
    assert.equal(trace(cmd,progress(cmd)).pending,1);
});
