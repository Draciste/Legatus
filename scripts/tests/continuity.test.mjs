import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHmac} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {buildClient,runInvocation} from '../openai-agents.mjs';
import {observeResponse} from '../openai-observations.mjs';
import {connectLiveVideo,compareVideoMarkers} from '../openai-live-video.mjs';
import {daybreakAccess,collectCosts,cacheComparison} from '../openai-paired.mjs';
import {projectClient,recover,reconcile,measureRecovery} from '../openai-recovery.mjs';
import {exerciseRecovery} from '../qualification-recovery.mjs';
import {githubSnapshot,runReview,checkCitation} from '../openai-review-flow.mjs';
import {watchRecipes,modelWarnings,retirementTable,platformRefresh,withLifecycle} from '../openai-watch.mjs';

const root=fileURLToPath(new URL('../agents-sdk/',import.meta.url));
const project='proj_1',organization='org_fixture',model='gpt-6.2-cyber';
const sdk=f=>buildClient('sk-local-fixture',root,f,'admin-local');
async function folder(t){
    const dir=await mkdtemp(join(tmpdir(),'legatus-č 東京-'));
    t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
    return dir;
}
const timestamp=Date.parse('2026-12-25T01:02:00Z');

test('deadline evidence survives turn transitions, duplicates and clock regression are flagged',()=>{
    const check=output=>{const r={};observeResponse(r,{output},{});return r.toolEvidence;};
    const items=['activated','updated','turn_start'].map((reason,i)=>({reason,type:'reasoning_deadline',id:'rd_'+i,
        deadline:new Date(timestamp+i*10000).toISOString()}));
    const instant=(suffix,id='rd_x')=>({...items[1],deadline:'2026-12-25T01:02:00.'+suffix+'Z',id});
    for(const sameOrEarlier of ['1239','123900000','123899999'])
        assert.equal(check([instant('123900','rd_1'),instant(sameOrEarlier)]).state,'review');
    assert.equal(check([instant('123900','rd_1'),instant('123900001')]).state,'observed');
    const utc={...items[0],deadline:'2026-12-25T18:20:00+00:00'};
    assert.equal(check([utc]).state,'observed');
    for(const patch of [{id:undefined},{deadline:'2026-12-25T18:20:00+01:00'}])
        assert.equal(check([{...utc,...patch}]).state,'review');
    assert.deepEqual(check(items).currentDeadline,{reason:'turn_start',deadline:items[2].deadline});
    assert.equal(check([items[2]]).state,'observed');
    for(const bad of [items[0],items[2],{...items[1],id:'rd_4'},{...items[0],reason:'other'}]){
        const row=check([...items,bad]);
        assert.equal(row.state,'review');
        assert.equal(row.currentDeadline,null);
    }
});

test('video result binds interval, modalities and frame points to the same call',()=>{
    const base={call_id:'tool_1',execution:'server',status:'completed'};
    const frames=[{timestamp_seconds:1.5},{timestamp_seconds:3}],audio={start_seconds:1};
    function check(modalities,output,id=base.call_id){
        const r={};
        observeResponse(r,{output:[{...base,id:'vc_1',file_id:'file_1',type:'video_read_call',start_seconds:1,end_seconds:7,modalities},
            {...base,id:'vr_1',type:'video_read_call_output',output,call_id:id}]},{});
        return r.toolEvidence;
    }
    const ok=check(['frames','audio'],{frames,audio});
    assert.equal(ok.state,'observed');
    assert.deepEqual(ok.ranges[0].requestedInterval,[1,7]);
    assert.deepEqual(ok.ranges[0].frameTimes,[1.5,3]);
    assert.equal(ok.ranges[0].observedDuration,null);
    assert.equal(ok.fullVideoCoverage,false);
    assert.equal(check(['audio'],{audio}).state,'observed');
    for(const row of [check(['frames'],{audio}),check(['audio'],{frames}),check(['frames','audio'],{frames}),
        check(['frames'],{frames},'tool_2'),check(['frames'],{frames:[...frames].reverse()}),check(['audio'],{audio:{start_seconds:0}})])
        assert.equal(row.state,'review');
});

test('Live video refuses missing media or missing receiver samples and preserves session binding',async()=>{
    await assert.rejects(connectLiveVideo({audioTrack:{kind:'audio',readyState:'live',enabled:true}}),/audio and video/);
    const expected=['r','b'].map((marker,i)=>({atMs:i,marker,sessionId:'live_1'}));
    assert.equal(compareVideoMarkers(expected,expected.map(m=>({...m,atMs:m.atMs+88})),'live_1').match,true);
    for(const received of [[],[expected[0]],[...expected].reverse(),expected.map(m=>({...m,sessionId:'other'}))])
        assert.equal(compareVideoMarkers(expected,received,'live_1').match,false);
});

test('fresh runtime accepts once across timeout, process loss and two resumptions',async()=>{
    const r=await exerciseRecovery(root);
    assert.deepEqual([r.accepted,r.reads,r.handOffs,r.syntheticRequests],[1,2,1,3]);
    assert.ok(r.recoveryMs>=0);
    for(const [resourceId,state] of [[undefined,'unconfirmed'],['resp_id','not-retrievable']]){
        const result=await measureRecovery({project,stored:false,resourceId,disconnectedAt:0,now:()=>5});
        assert.deepEqual([result.state,result.reads,result.resubmissions,result.elapsedMs],[state,0,0,5]);
    }
});

test('retirement refresh re-arms a changed date and drops stale capability evidence',async t=>{
    const dir=await folder(t);
    const row='| **Jan 6, 2027** | \x60voice\x60 | Deprecated |';
    const props={remaining:{type:'number'},currency:{type:'string'},organization:{type:'string'},asOf:{type:'string',format:'date-time'}};
    const descriptor={name:'read_organization_api_credit_balance',annotations:{readOnlyHint:true},
        outputSchema:{type:'object',properties:props,required:Object.keys(props)}};
    await writeFile(join(dir,'funding-tools.json'),JSON.stringify({version:'v2',observedAt:new Date(timestamp).toISOString(),tools:[descriptor]}));
    await watchRecipes({recipes:[{id:'xx',model:'voice'},{id:'old',model:'voice',scope:'historical'}],
        defer:{model:'voice',date:'2027-01-06',until:timestamp+5000}},dir,timestamp);
    const first=await platformRefresh(dir,null,null,timestamp,async()=>row);
    assert.equal(first.funding.candidates[0].name,descriptor.name);
    const a=await modelWarnings(dir,first,timestamp);
    assert.deepEqual(a.rows.map(x=>[x.deferred,x.source]),[[true,'public']]);
    const b=await platformRefresh(dir,first,null,timestamp+1,async()=>row.replace('6,','7,'));
    assert.equal((await modelWarnings(dir,b,timestamp+1)).rows[0].deferred,false);
    await writeFile(join(dir,'cache.json'),JSON.stringify({platform:b}));
    assert.equal((await withLifecycle({model:'voice'},dir,timestamp+2)).modelObservation.shutdown_date,'2027-01-07');
    const later=timestamp+3*86400000;
    const c=await platformRefresh(dir,b,null,later,async()=>{throw Error('offline');});
    assert.equal((await modelWarnings(dir,c,later)).rows[0].source,'last-known');
    assert.deepEqual(c.funding.candidates,[]);
    assert.equal((await withLifecycle({model:'voice'},dir,later)).modelObservation,undefined);
    assert.throws(()=>retirementTable(row+'\n'+row.replace('6,','7,')));
});

test('workload identity rotates, expires, and cannot use a personal key on failure',async t=>{
    const file=join(await folder(t),'subject.jwt'),now=Math.floor(Date.now()/1000);
    const env={LEGATUS_WIF_PROVIDER:'provider_id',LEGATUS_WIF_ACCOUNT:'account_id',LEGATUS_WIF_PROJECT:project,
        LEGATUS_WIF_TOKEN_FILE:file,OPENAI_API_KEY:'sk-unused-not-a-fallback'};
    const jwt=i=>'e30.'+Buffer.from(JSON.stringify({exp:i>0?now+120:now-1,i})).toString('base64url')+'.fixture';
    let count=0,reads=0;
    const client=await projectClient(project,env,async(url,init)=>{
        const headers=new Headers(init.headers);
        if(new URL(url).hostname==='auth.openai.com'){
            assert.equal(headers.has('authorization'),false);
            assert.ok(String(init.body).includes(jwt(++count)));
            return Response.json({access_token:'access'+count,token_type:'Bearer',expires_in:1});
        }
        assert.equal(headers.get('openai-project'),project);
        assert.equal(headers.get('authorization'),'Bearer access'+(++reads));
        return Response.json({object:'list',data:[]});
    });
    for(const i of [1,2,0]){
        await writeFile(file,jwt(i));
        if(i)await client.models.list();
        else await assert.rejects(client.models.list());
        if(i)await new Promise(r=>setTimeout(r,1050));
    }
    assert.deepEqual([count,reads],[2,2]);
    await assert.rejects(projectClient('proj_other',env));
    await assert.rejects(projectClient(project,{...env,LEGATUS_WIF_TOKEN_FILE:''}));
});

test('signed deliveries are reconciled on replay with persistent receipt and one committed handoff',async t=>{
    const dir=await folder(t),secret=Buffer.from('local-fixture'),stamp=String(Math.floor(Date.now()/1000));
    const old=process.env.OPENAI_WEBHOOK_SECRET;
    process.env.OPENAI_WEBHOOK_SECRET='whsec_'+secret.toString('base64');
    t.after(()=>{if(old===undefined)delete process.env.OPENAI_WEBHOOK_SECRET;else process.env.OPENAI_WEBHOOK_SECRET=old;});
    const id='resp_x';
    const payload=JSON.stringify({id:'evt_1',type:'response.completed',data:{id}});
    const signature=createHmac('sha256',secret).update(['wh_1',stamp,payload].join('.')).digest('base64');
    const delivery={expectedId:id,payload,headers:{'webhook-id':'wh_1','webhook-timestamp':stamp,'webhook-signature':'v1,'+signature}};
    const answer={id,object:'response',status:'in_progress'};
    const client=()=>sdk(async()=>Response.json(answer));
    const pending=await reconcile({project,delivery},await client(),dir);
    assert.equal(pending.status,'in_progress');
    assert.equal(pending.resultDelivery,'not-ready');
    assert.deepEqual(pending.eventShape.issues,['missing-created-at']);
    answer.status='completed';answer.output=[{type:'message',id:'msg_result',status:'completed',role:'assistant',content:[{type:'output_text',text:'Hi'}]}];
    const a=await reconcile({project,delivery},await client(),dir);
    assert.deepEqual([a.duplicate,a.handoff.first],[true,true]);
    assert.deepEqual([a.eventSeen,a.deliverySeen,a.resultDelivery],[true,true,'first-handoff']);
    const b=await reconcile({project,delivery},await client(),dir);
    assert.equal(b.handoff.first,false);
    assert.equal(b.resultDelivery,'existing-handoff');
    for (const [extra,issue] of [[{type:'response.'},'incomplete-type'],[{type:'response.new_kind'},'unrecognized-type'],
        [{object:'something'},'unexpected-object'],[{created_at:'unknown'},'invalid-created-at'],[{created_at:1.9},'invalid-created-at'],[{},null]]){
        const body=JSON.stringify({...JSON.parse(payload),created_at:Number(stamp),object:'event',...extra});
        const sig=createHmac('sha256',secret).update(['wh_1',stamp,body].join('.')).digest('base64');
        const d={...delivery,payload:body,headers:{...delivery.headers,'webhook-signature':'v1,'+sig}};
        const r=await reconcile({project,delivery:d},await client(),await folder(t));
        assert.equal(r.resultDelivery,'first-handoff');
        assert.equal(r.eventShape.state,issue?'review':'recognized');
        assert.deepEqual(r.eventShape.issues,issue?[issue]:[]);
    }
    await assert.rejects(reconcile({project,delivery:{...delivery,payload:payload+' '}},await client(),dir));
    answer.output[0].content[0].text='Changed';
    await assert.rejects(recover({project,resourceId:id},await client(),dir),/conflicts/);
    answer.id='resp_other';
    await assert.rejects(recover({project,resourceId:id},await client(),dir),/mismatch/);
});

test('cost collection binds both pages to the actual period and organization including corrections',async()=>{
    const startTime=Date.UTC(2026,11,18)/1000,endTime=startTime+172800;
    const plan={organization,projectId:project,startTime,endTime};
    let other=false;
    const client=await sdk(async url=>{
        const i=Number(new URL(url).searchParams.has('page')),start=startTime+i*86400;
        const amount=value=>({value,currency:'usd'});
        return Response.json({object:'page',has_more:!i,next_page:i?null:'page_2',data:[
            {object:'bucket',start_time:start,end_time:start+86400,results:[
                {object:'organization.costs.result',project_id:project,amount:amount(i?-0.1:0.3),list_amount:amount(i?0:0.6),
                    model_family:'gpt-6',api_source:'agents_api',completion_window:'8h'}]}]},
            {headers:{'openai-organization':i&&other?'org_other':organization}});
    });
    const row=await collectCosts(plan,client);
    assert.deepEqual([row.pageCount,row.amount,row.difference,row.remainingCredit],[2,0.2,0.4,null]);
    other=true;
    await assert.rejects(collectCosts(plan,client),/organization/);
});

test('cache comparison rejects a changed answer, replay or different history',()=>{
    const request={model:'fixture',input:[{role:'user',content:'answer'}]};
    const response={model:request.model,service_tier:'default',status:'completed',
        output:[{type:'message',id:'msg_result',status:'completed',role:'assistant',content:[{type:'output_text',text:'yes'}]}],
        usage:{input_tokens:2000,output_tokens:1,input_tokens_details:{cached_tokens:1000,cache_write_tokens:0}}};
    const update={type:'configuration_update',tools:{add:[{definition:{type:'function',name:'test',parameters:{type:'object',properties:{}}}}]}};
    const runs=[{request,response:{...response,id:'resp_a'}},{request:{...request,input:[...request.input,update]},
        response:{...response,id:'resp_b',usage:{...response.usage,input_tokens_details:{cached_tokens:1800,cache_write_tokens:0}}}}];
    const plan={expected:'yes',runs,prices:{currency:'USD',model:'fixture',input:2,cached:1,output:4}};
    const result=cacheComparison(plan);
    assert.equal(result.pairs[0].cachedDelta,800);
    assert.ok(result.pairs[0].estimatedCostDeltaUSD<0);
    assert.equal(result.actualBill,null);
    const staticPair=structuredClone(plan);
    staticPair.mode='static-tools';
    const alternate=staticPair.runs[1];
    alternate.request.input.pop();
    alternate.request.tools=[update.tools.add[0].definition];
    alternate.response.usage.input_tokens_details={cached_tokens:1000,cache_write_tokens:1000,
        cache_write_tokens_details:{ttl_30m_tokens:1000,ttl_12h_tokens:0}};
    assert.equal(cacheComparison(staticPair).pairs[0].estimatedCostDeltaUSD,null);
    staticPair.prices.write30m=2.5;
    staticPair.prices.write12h=5;
    assert.ok(Math.abs(cacheComparison(staticPair).pairs[0].estimatedCostDeltaUSD-0.0005)<1e-10);
    assert.throws(()=>cacheComparison({...staticPair,mode:'configuration-update'}));
    assert.throws(()=>cacheComparison({...plan,expected:'no'}));
    for(const change of [p=>p.response.id='resp_a',p=>p.request.instructions='other',p=>p.response.model='other',p=>p.expectedId='resp_not_b',
        p=>p.response.incomplete_details={reason:'max_output_tokens'},
        p=>p.response.output.push({...p.response.output[0],content:[{type:'output_text',text:''}]}),
        p=>delete p.response.output[0].id,p=>delete p.response.output[0].status]){
        const copy=structuredClone(plan);change(copy.runs[1]);assert.throws(()=>cacheComparison(copy));
    }
});

test('Daybreak model approval is separate from project visibility and billing',()=>{
    const base={model,project,organization,program:'daybreak_red'};
    const observations=['organization','project','visibility','modelApproval'].map(kind=>({...base,kind,
        source:kind==='visibility'?'models.retrieve':'organization-admin',allowed:true,checkedAt:new Date(timestamp).toISOString()}));
    const plan={...base,defaultProject:false,observations};
    const row=daybreakAccess(plan,timestamp);
    assert.equal(row.state,'reported-eligible');
    assert.equal(row.billing.defenseFactoryCreditsAssumed,false);
    assert.equal(daybreakAccess({...plan,observations:[...observations,{...observations[0],approval:'blue'}]},timestamp).state,'unknown');
    for(const change of [{project:'proj_else'},{organization:'org_else'},{observations:observations.slice(0,3)}])
        assert.equal(daybreakAccess({...plan,...change},timestamp).state,'unknown');
    assert.equal(daybreakAccess({...plan,defaultProject:true},timestamp).state,'blocked');
    assert.equal(daybreakAccess(plan,timestamp+300000).state,'unknown');
});

const repository='Example/Demo',head='a'.repeat(40),baseTip='b'.repeat(40),mergeBase='c'.repeat(40);
const run={id:71,run_attempt:2,repository:{full_name:repository},head_repository:{full_name:repository},workflow_id:22,head_branch:'main',event:'push',
    head_sha:head,status:'completed',conclusion:'failure',created_at:'2026-12-24T05:10:00Z'};
const ci={repository,runId:71,attempt:2,kind:'ci',project,vaultId:'vault_read',readOnlyConfirmed:true,limitCents:20};
const pr={...ci,pull:3,kind:'review'};
const git=async(url,params)=>{
    assert.equal(params.redirect,'error');
    const route=new URL(url).pathname.split(repository)[1];
    if(route==='/actions/runs/71/attempts/2/jobs')return Response.json({total_count:2,jobs:['Set up job','Run tests'].map((name,i)=>({
        id:i+1,name:'OS'+i,run_id:71,run_attempt:2,head_sha:head,status:'completed',conclusion:'failure',
        steps:[{number:4,name,conclusion:'failure'}]}))});
    if(route.startsWith('/actions/workflows/'))return Response.json({workflow_runs:[{...run,id:70,created_at:'2026-12-22T05:10:00Z',conclusion:'success'}]});
    if(route==='/actions/runs/71'||route==='/actions/runs/71/attempts/2')return Response.json(run);
    if(route==='/pulls/3')return Response.json({number:3,head:{sha:head},base:{repo:run.repository,sha:baseTip},changed_files:1});
    if(route==='/pulls/3/files')return Response.json([{filename:'Ž東京.py'}]);
    if(route==='/compare/'+baseTip+'...'+head)return Response.json({base_commit:{sha:baseTip},merge_base_commit:{sha:mergeBase}});
    throw Error('Unexpected GitHub request');
};

test('review follows one exact CI attempt or PR to its cited answer and checks drift again',async t=>{
    const dir=await folder(t);
    for(const plan of [ci,pr,{...pr,kind:'security'}]){
        let drift='',sends=0,session,wrong=false,extra=false;
        const snapshot=async p=>{
            const x=await githubSnapshot(p,git,null);
            if(drift==='base')x.target.baseTip='d'.repeat(40);
            if(drift==='head')x.target.head='d'.repeat(40);
            if(drift==='attempt')x.latest++;
            return x;
        };
        const proposal=await runReview(plan,{dir,snapshot});
        const {target,digest}=proposal;
        assert.equal(proposal.dispatch,false);
        const isCI=plan.kind==='ci';
        if(isCI){
            assert.deepEqual(proposal.evidence.failedSteps.map(s=>s.signal),['setup','test-step']);
            assert.equal(proposal.evidence.previousSuccess.id,70);
        }else assert.deepEqual(proposal.evidence.paths,['Ž東京.py']);
        const client=await sdk(async(url,init)=>{
            const route=new URL(url).pathname;
            if(init.method==='POST'){
                sends++;
                assert.ok(route.endsWith('/sessions'));
                const q=JSON.parse(init.body);
                assert.equal(q.spend_control.limit,20);
                assert.equal(q.metadata.job_ref,digest);
                assert.deepEqual(q.vault_ids,['vault_read']);
                assert.equal(q.agent_id,isCI?'openai-ci-v1':plan.kind==='security'?'openai-security-v1':'openai-code-review-v1');
                session={...q,id:'sess_p',object:'agent.session',agent:{id:q.agent_id},status:'idle'};
                return Response.json(session);
            }
            const turn={object:'agent.session.turn',id:'turn_1',subagent_id:null,agent_id:session.agent.id,session_id:'sess_p',status:'completed'};
            if(route.endsWith('/sessions/sess_p'))return Response.json(session);
            if(route.endsWith('/sessions/sess_p/turns'))return Response.json({data:extra?[turn,{...turn,id:'turn_late'}]:[turn],has_more:false});
            if(route.endsWith('/turns/turn_1'))return Response.json(turn);
            assert.ok(route.endsWith('/turns/turn_1/items'));
            const report={target,assessment:'Result',citations:[{evidence:'fixture',...(isCI?{job:2,step:wrong?17:4}:{path:wrong?'other':'Ž東京.py'})}]};
            return Response.json({data:[{id:'msg_x',turn_id:turn.id,type:'message',role:'user',status:'completed',phase:null,
                content:[{type:'input_text',text:session.input}]},
                {id:'msg_y',turn_id:turn.id,type:'message',role:'assistant',status:'completed',phase:'final_answer',
                content:[{type:'output_text',text:JSON.stringify(report)}]}],has_more:false});
        });
        const opts={dir,snapshot,client};
        const approve={...plan,approve:digest},resume={...plan,resume:digest};
        if(isCI){
            drift='attempt';assert.equal((await runReview(approve,opts)).state,'superseded');
        }else for(drift of ['base','head'])await assert.rejects(runReview(approve,opts),/changed/);
        drift='';
        const result=await runReview(approve,opts);
        assert.equal(result.state,'scope-and-citations-matched');
        assert.equal(result.correctnessVerified,false);
        assert.equal((await runReview(resume,opts)).handoff.first,false);
        await assert.rejects(runReview(approve,opts),/Prior dispatch/);
        let calls=0;
        const late=await runReview(resume,{...opts,snapshot:p=>{if(calls++)drift=isCI?'attempt':'head';return snapshot(p);}});
        assert.equal(late.state,'stale-review');
        drift='';
        for(const change of ['busy','vault','turn','limit']){
            const origin=structuredClone(session);
            let reads=0;
            const job=runReview(resume,{...opts,snapshot:p=>{
                if(++reads===2){
                    if(change==='busy')session.status='in_progress';
                    if(change==='vault')session.vault_ids=['vault_foreign'];
                    if(change==='turn')extra=true;
                    if(change==='limit')session.spend_control.limit=941;
                }
                return snapshot(p);
            }});
            if(change==='busy')assert.equal((await job).state,'check-session');
            else await assert.rejects(job,change==='turn'?/Ambiguous review turn/:/scope/);
            assert.equal(reads,2);
            extra=false;session=origin;
        }
        drift='';wrong=true;
        await assert.rejects(runReview(resume,opts),/conflicts/);
        assert.equal(sends,1);
    }
});

test('MCP Tasks reconnects with an allowlisted remote ID without resubmitting the job',async t=>{
    const dir=await folder(t);
    async function read(status,enable=true){
        const src="import {serve} from "+JSON.stringify(new URL('../openai-workbench-mcp.mjs',import.meta.url).href)+";"+
            "const client={beta:{agents:{}},responses:{retrieve:id=>({asResponse:async()=>Response.json({object:'response',id,status:'"+
            status+"',output:[{type:'message',id:'msg_result',status:'completed',role:'assistant',content:[{type:'output_text',text:'Good'}]}]})})}};await serve(null,null,null,client);";
        const proc=spawn(process.execPath,['--input-type=module','-e',src],{windowsHide:true,stdio:['pipe','pipe','inherit'],
            env:{SystemRoot:process.env.SystemRoot,LEGATUS_UPDATE_DIR:dir,LEGATUS_UPDATE_MODE:'manual',
                LEGATUS_MCP_REMOTE_PROJECT:project,LEGATUS_MCP_REMOTE_IDS:enable?'resp_1':''}});
        const reader=createInterface({input:proc.stdout})[Symbol.asyncIterator]();
        let id=0;
        const send=async(method,params)=>{
            proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n');
            for(;;){
                const {value,done}=await reader.next();assert.equal(done,false);
                const x=JSON.parse(value);
                if(x.id===id)return x;
            }
        };
        try{
            await send('initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'probe',version:'1'},capabilities:{}});
            const tools=(await send('tools/list',{})).result.tools;
            assert.equal(tools.some(t=>t.name==='recover_remote'),enable);
            if(!enable)return;
            const name='recover_remote';
            const blocked=await send('tools/call',{name,arguments:{resourceId:'resp_other'}});
            assert.ok(blocked.error||blocked.result?.isError);
            const task=(await send('tools/call',{name,arguments:{resourceId:'resp_1'},task:{}})).result.task;
            const result=await send('tasks/result',{taskId:task.taskId});
            assert.equal(result.result._meta['io.modelcontextprotocol/related-task'].taskId,task.taskId);
            return JSON.parse(result.result.content[0].text);
        }finally{proc.stdin.end();proc.kill();}
    }
    await read('completed',false);
    assert.equal((await read('in_progress')).handoff,undefined);
    assert.equal((await read('completed')).handoff.first,true);
    assert.equal((await read('completed')).handoff.first,false);
});

test('admin limits and rate rows reach the correct read authority without implying available credit',async()=>{
    for(const scope of ['organization','project','rates']){
        const rate=scope==='rates';
        const data=rate?{object:'list',has_more:false,data:[{object:'project.rate_limit',model:'fixture',id:'rate_1',
            max_requests_per_1_minute:12,max_tokens_per_1_minute:800}]}:
            {object:scope+'.spend_limit',currency:'USD',threshold_amount:100,interval:'month',enforcement:{status:'enforcing'}};
        const action=rate?'admin.projects.rates.list':scope==='project'?'admin.projects.spend.retrieve':'admin.spend.retrieve';
        const client=await sdk(async(url,init)=>{
            assert.equal(init.method,'GET');
            assert.equal(new Headers(init.headers).get('authorization'),'Bearer admin-local');
            return Response.json(data);
        });
        const old=process.exitCode;
        let result;
        try{
            await runInvocation(client,{action,request:{},...(scope==='organization'?{}:{id:project})},v=>{result=v;});
            if(rate)assert.equal(result.receipt.rateLimits.models,1);
            else assert.deepEqual([result.receipt.spendLimit.scope,result.receipt.spendLimit.remainingCredit],[scope,null]);
        }finally{process.exitCode=old;}
    }
});


test('WebSocket loss before and after acceptance measures the actual bounded recovery route once',async t=>{
    const {runResponsesPilot}=await import('../openai-responses-pilot.mjs');
    const before=process.env.LEGATUS_UPDATE_DIR;
    process.env.LEGATUS_UPDATE_DIR=await folder(t);
    t.after(()=>{if(before==null)delete process.env.LEGATUS_UPDATE_DIR;else process.env.LEGATUS_UPDATE_DIR=before;});
    for(const mode of ['unconfirmed','not-retrievable','recovered','answer-mismatch']){
        let sends=0,reads=0,wire,row,headers;
        class Socket extends EventTarget{
            readyState=1;
            constructor(url,options){super();headers=options.headers;}
            send(raw){
                sends++;wire=JSON.parse(raw);
                if(mode!=='unconfirmed')this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({
                    type:'response.created',sequence_number:0,response:{id:'resp_'+mode,object:'response',model:'fixture',status:'in_progress'}})}));
                this.close();
            }
            close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
        }
        const stored=mode!=='not-retrievable';
        const client=await sdk(async(url,init)=>{
            reads++;
            assert.equal(new Headers(init.headers).get('openai-project'),project);
            assert.equal(init.method,'GET');
            return Response.json({object:'response',id:'resp_'+mode,model:'fixture',status:'completed',output:[{type:'message',id:'msg_result',status:'completed',role:'assistant',
                content:[{type:'output_text',text:mode==='recovered'?'ORCHID-724':'wrong'}]}]});
        });
        client.WebSocketTransport=Socket;
        const old=process.exitCode;
        try{
            await runResponsesPilot(client,'sk-fake-offline-connection',{request:{model:'fixture',order:'websocket-first',
                ...(stored?{recoveryProject:project}:{})}},v=>{if(v.kind==='result')row=v.data;});
        }finally{process.exitCode=old;}
        assert.equal(row.status,'partial');
        const result=row.arms.websocket.turns[0].recovery;
        assert.equal(result.state,mode);
        assert.equal(wire.store,stored);
        assert.equal(headers['OpenAI-Project'],stored?project:undefined);
        assert.equal(result.resubmissions,0);
        assert.ok(result.elapsedMs>=0);
        assert.deepEqual([sends,reads],[1,['recovered','answer-mismatch'].includes(mode)?1:0]);
    }
});

test('credit reader appearance, conflicts, revocation and host clock prevent implicit promotion',async t=>{
    const {reviewAtHostTime}=await import('../openai-funding.mjs');
    const before=process.env.LEGATUS_UPDATE_DIR,dir=await folder(t);
    process.env.LEGATUS_UPDATE_DIR=dir;
    t.after(()=>{if(before==null)delete process.env.LEGATUS_UPDATE_DIR;else process.env.LEGATUS_UPDATE_DIR=before;});
    const version='1.2.3',name='get_organization_api_credit_balance',asOf=new Date(Date.now()-1000).toISOString();
    const fields={remaining:{type:'number'},currency:{type:'string'},organization:{type:'string'},asOf:{type:'string',format:'date-time'}};
    const tool={name,annotations:{readOnlyHint:true},outputSchema:{type:'object',properties:fields,required:Object.keys(fields)}};
    const {context}=await import('../update/core.mjs');
    const {mkdir}=await import('node:fs/promises');
    const {stateDir}=await context();
    await mkdir(stateDir,{recursive:true});
    const file=join(stateDir,'funding-tools.json');
    await writeFile(file,JSON.stringify({observedAt:asOf,version,tools:[tool]}));
    const input={workload:'platform',scope:{organization},panel:{loaded:true,organization,organizationAfter:organization,
        checkedAt:asOf,label:'Remaining credit',currency:'USD',value:'$4.00'},
        comparison:{name,version,surface:'mcp',asOf,organization,authorized:true,remaining:4,currency:'USD'}};
    assert.equal((await reviewAtHostTime(input)).comparison.state,'matched');
    for(const change of [{authorized:false},{organization:'org_2'},{asOf:new Date(Date.now()-80000).toISOString()}])
        assert.equal((await reviewAtHostTime({...input,comparison:{...input.comparison,...change}})).comparison.state,'unverified');
    const facts={...input,scope:{organization,project},estimatedAmount:5,modelGroup:'group',unit:'tokens',sharingEligible:true,
        observations:[{kind:'daily-sharing',scopeId:project,source:'billing',evidence:'observed',unit:'tokens',remaining:8,
            modelGroup:'group',available:true,checkedAt:asOf,validUntil:new Date(Date.now()+60000).toISOString()}]};
    assert.equal((await reviewAtHostTime(facts)).dailyCoverage.state,'estimated-fit');
    input.comparison.remaining=6;
    const disputed=await reviewAtHostTime(facts);
    assert.equal(disputed.dailyCoverage.state,'unknown');
    assert.equal(disputed.observations.find(x=>x.kind==='daily-sharing').eligibleEstimateFits,null);
    assert.equal((await reviewAtHostTime(input)).comparison.state,'conflict');
    await writeFile(file,JSON.stringify({observedAt:asOf,version,tools:[]}));
    assert.equal((await reviewAtHostTime({...input,capabilities:[{...tool,version,surface:'mcp'}]})).comparison.state,'unverified');
    const revoked=await reviewAtHostTime(input);
    assert.equal(revoked.comparison.state,'unverified');
    assert.equal(revoked.organizationBalance.remaining,4);
});


test('SSE separates missing bytes, heartbeat, actual progress, per-frame and total event limits',async()=>{
    const client=await sdk(async()=>{throw Error('offline');});
    async function read(parts,limits,open=false){
        const body=new ReadableStream({start(c){
            for(const p of parts)c.enqueue(Buffer.from(p));
            if(!open)c.close();
        }});
        const receipt={},controller=new AbortController();
        const timer=setTimeout(()=>controller.abort(Error('deadline')),100);
        try{
            for await(const x of client.readResponseEvents(new Response(body),controller.signal,receipt,limits))assert.ok(x);
        }catch(e){receipt.problem=e.message;}
        finally{clearTimeout(timer);}
        return receipt;
    }
    const progress='data: {"type":"response.created"}\n\n';
    for(const [chunks,phase] of [[[],'first-byte'],[[': ping\n\n','data: {"type":"keepalive"}\n\n'],'first-event'],
        [[progress,': ping\n\n'],'after-progress']]){
        const row=await read(chunks,{},true);
        assert.equal(row.streamTiming.atDeadline,phase);
    }
    assert.match((await read([progress.slice(0,12),progress.slice(12)],{maxFrameBytes:20})).problem,/frame/);
    assert.match((await read([progress,progress],{maxEvents:1})).problem,/count/);
    const ok=await read([progress,progress],{maxFrameBytes:progress.length});
    assert.equal(ok.streamTiming.progressEvents,2);
    assert.equal(ok.problem,undefined);
});

test('restart after each handoff stage never exposes a partial artifact or replaces the winner',async t=>{
    const {spawnSync}=await import('node:child_process');
    const {publishOnce,hash}=await import('../openai-recovery.mjs');
    const dir=await folder(t);
    const value={data:'Å A\u030A ž 東京'};
    for(const stage of ['written','synced','published']){
        const key=hash(stage);
        const child=spawnSync(process.execPath,['--input-type=module','-e',
            'import {publishOnce} from '+JSON.stringify(new URL('../openai-recovery.mjs',import.meta.url).href)+
            ';await publishOnce('+[dir,key,value].map(v=>JSON.stringify(v)).join(',')+',s=>{if(s==="'+stage+'")process.exit(41)});'],
            {timeout:15000,windowsHide:true});
        assert.equal(child.status,41,child.stderr.toString());
        if(stage!=='published')await assert.rejects(readFile(join(dir,key+'.json')),{code:'ENOENT'});
        const r=await Promise.all([publishOnce(dir,key,value),publishOnce(dir,key,value)]);
        assert.equal(r.filter(x=>x.first).length,stage==='published'?0:1);
        assert.deepEqual(JSON.parse(await readFile(join(dir,key+'.json'))),value);
        await assert.rejects(publishOnce(dir,key,{data:'stale'}),/conflicts/);
    }
});

test('real watch command and updater use a single installation-specific directory',async t=>{
    const {spawnSync}=await import('node:child_process');
    const dir=await folder(t);
    const invoke=(file,...args)=>{
        const child=spawnSync(process.execPath,[fileURLToPath(new URL('../'+file,import.meta.url)),...args],{windowsHide:true,
            timeout:20000,encoding:'utf8',env:{...process.env,LEGATUS_UPDATE_DIR:dir,LEGATUS_UPDATE_MODE:'manual'}});
        assert.equal(child.status,0,child.stderr);
        return JSON.parse(child.stdout);
    };
    const file=join(dir,'příkaz.json');
    await writeFile(file,JSON.stringify({recipes:[{id:'speech',model:'tts-1'}]}));
    const a=invoke('openai-workbench.mjs','recipes.watch',file);
    assert.equal(a.watched[0].model,'tts-1');
    const b=invoke('openai-agents.mjs','update','status');
    assert.equal(b.modelWatch.rows[0].id,'speech');
    assert.equal(b.modelWatch.rows[0].date,'2027-01-06');
});


test('Agents and Batch recovery distinguish a session state from a turn and output file references',async t=>{
    const dir=await folder(t);
    const client=await sdk(async url=>new URL(url).pathname.endsWith('/sess_1')?
        Response.json({id:'sess_1',object:'agent.session',status:'idle'}):
        Response.json({id:'batch_1',object:'batch',status:'completed',input_file_id:'file-in',output_file_id:'file-ok',error_file_id:'file-err',
            request_counts:{total:2,completed:1,failed:1}}));
    const s=await recover({project,resourceId:'sess_1'},client,dir);
    assert.equal(s.next,'pin-turn-to-retrieve-output');
    assert.equal(s.handoff,undefined);
    const b=await recover({project,resourceId:'batch_1'},client,dir);
    assert.equal(b.handoff.kind,'file-references');
    assert.equal(b.contentVerified,false);
    await assert.rejects(recover({project,resourceId:'batch_1',turnId:'turn_x'},client,dir));
});

test('disabled configuration update produces an explicit diagnostic without replay or message disclosure',async()=>{
    let calls=0,row;
    const client=await sdk(async()=>{
        calls++;
        return Response.json({error:{message:"Updates to 'tools' are not enabled for this organization.",type:'invalid_request_error'}},{status:400});
    });
    const old=process.exitCode;
    try{
        await runInvocation(client,{action:'responses.create',request:{model:'fixture',input:[
            {type:'configuration_update',tools:{add:[{definition:{type:'function',name:'unused'}}]}},{role:'user',content:'hi'}]}},v=>{row=v;});
        assert.equal(calls,1);
        assert.equal(row.receipt.dynamicTools.state,'organization-not-enabled');
        assert.equal(row.receipt.dynamicTools.autoRetry,false);
        assert.equal(row.apiMessage,undefined);
    }finally{process.exitCode=old;}
});

test('Live sender releases cloned tracks on refusal, timeout and shutdown without affecting native inputs',async t=>{
    const track=kind=>({kind,readyState:'live',enabled:true,clone(){return track(kind);},stop(){this.readyState='ended';}});
    let incoming,accepted=false,closed,terminate=false,channel,tracks=[],ready={id:'live_1',model:'gpt-live-1.2'};
    class Peer{
        connectionState='connected';
        addTransceiver(t){tracks.push(t);return {mid:t.kind,currentDirection:t.kind==='video'&&!accepted?'inactive':'sendrecv',receiver:{track:track(t.kind)},setCodecPreferences(){}};}
        close(){closed=true;}
        createDataChannel(){return channel=this.events=Object.assign(new EventTarget(),{readyState:'open'});}
        async createOffer(){return {sdp:'test'};}
        async setLocalDescription(x){this.localDescription=x;}
        async setRemoteDescription(){
            assert.ok(tracks.slice(-2).every(t=>!t.enabled));
            if(ready)this.events.dispatchEvent(new MessageEvent('message',{data:incoming??JSON.stringify({type:'session.started',session:ready})}));
            if(terminate)this.events.dispatchEvent(new MessageEvent('message',{data:'{"type":"session.closed"}'}));
        }
        async getStats(){return new Map();}
    }
    const original=[globalThis.RTCPeerConnection,globalThis.RTCRtpSender];
    t.after(()=>{[globalThis.RTCPeerConnection,globalThis.RTCRtpSender]=original;});
    globalThis.RTCPeerConnection=Peer;
    globalThis.RTCRtpSender={getCapabilities:()=>({codecs:[{mimeType:'video/H264'}]})};
    const args={audioTrack:track('audio'),videoTrack:track('video'),exchange:async q=>({...q,transport:{type:'webrtc',sdp:'answer'},session:{id:'live_1'}})};
    for(const dcid of [65535,-1,1.3,'4',null])
        await assert.rejects(connectLiveVideo({...args,dcid}),/dcid/);
    await assert.rejects(connectLiveVideo({...args,exchange:async q=>({...q,session:{id:'live_1'}})}),/SDP offer/);
    await assert.rejects(connectLiveVideo(args),/refused/);
    assert.ok(closed&&tracks.every(x=>x.readyState==='ended'));
    accepted=true;closed=false;
    const requested={...args,session:{model:ready.model,store:false,delegation:{type:'responses',responses:{include_input_audio:false}}}};
    for(const evidence of [{},{store:true},{store:false,delegation:{type:'responses',responses:{include_input_audio:true}}}]){
        ready={id:'live_1',model:ready.model,...evidence};
        await assert.rejects(connectLiveVideo(requested),/configuration/);
        assert.ok(tracks.slice(-2).every(t=>!t.enabled&&t.readyState==='ended'));
    }
    ready={...requested.session,id:'live_1'};terminate=true;
    await assert.rejects(connectLiveVideo(requested),/matching/);
    terminate=false;
    const ok=await connectLiveVideo(requested);
    channel.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'session.updated',session:{...ready,store:true}})}));
    assert.equal((await ok.sample()).state,'closed');
    assert.ok(tracks.slice(-2).every(t=>!t.enabled&&t.readyState==='ended'));
    await assert.rejects(connectLiveVideo(args),/configuration/); // unsolicited Responses delegation
    assert.ok(tracks.slice(-2).every(t=>!t.enabled&&t.readyState==='ended'));
    ready={id:'live_1',model:ready.model,store:false};
    for(const keys of ['"store":true,"store":false','"store":false,"store":true','"\\u0073tore":true,"store":false']){
        incoming=JSON.stringify({type:'session.started',session:ready}).replace('"store":false',keys);
        await assert.rejects(connectLiveVideo(args),/matching/);
        assert.ok(tracks.slice(-2).every(t=>!t.enabled&&t.readyState==='ended'));
    }
    incoming=undefined;
    for(const mode of ['ok','other','timeout','refused','bad-usage','other-close','owner-abort']){
        const c=await connectLiveVideo(args);
        assert.equal(c.receivedAudioTrack.kind,'audio');
        assert.notEqual(c.receivedAudioTrack,args.audioTrack);
        let sends=0;
        channel.send=msg=>{
            sends++;
            const {type,event_id}=JSON.parse(msg);
            assert.equal(type,'session.close');
            assert.ok(tracks.slice(-2).every(t=>!t.enabled));
            if(mode==='refused')throw Error('Channel refused send');
            if(['timeout','owner-abort'].includes(mode))return;
            const event={event_id:'terminal_event',type:'session.closed',client_event_id:mode==='other-close'?'another':event_id,
                reason:'close_requested',session:{...ready,id:mode==='other'?'live_other':ready.id},
                usage:{seconds:mode==='bad-usage'?-1:3}};
            channel.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(event)}));
        };
        assert.throws(()=>c.finish(-1),/timeout/);
        const pending=c.finish(20);
        assert.equal(c.finish(),pending);
        assert.throws(()=>c.setVideoEnabled(true),/stopped/);
        if(mode==='owner-abort')c.close();
        const verdict=await pending;
        assert.equal(sends,1);
        assert.equal(verdict.timedOut,mode==='timeout');
        assert.equal(verdict.closedByService,['ok','bad-usage','other-close'].includes(mode));
        assert.equal(verdict.requestedCloseConfirmed,['ok','bad-usage'].includes(mode));
        assert.equal(verdict.usage.state,mode==='bad-usage'?'invalid':['ok','other-close'].includes(mode)?'verified':'unverified');
        assert.equal(c.receivedAudioTrack,null);
        assert.ok(tracks.slice(-2).every(t=>!t.enabled&&t.readyState==='ended'));
    }
    const updated=await connectLiveVideo(args);
    channel.dispatchEvent(new MessageEvent('message',{data:'{"type":"session.updated","session":{"id":"live_1","store":true,"store":false}}'}));
    assert.equal((await updated.sample()).state,'closed');
    assert.ok(tracks.slice(-2).every(t=>!t.enabled&&t.readyState==='ended'));
    const obj=await connectLiveVideo(args);
    assert.equal(obj.confirmed.model,'gpt-live-1.2');
    assert.ok(tracks.slice(-2).every(t=>t.enabled));
    assert.equal((await obj.sample()).state,'unconfirmed');
    obj.setVideoEnabled(false);
    assert.deepEqual(tracks.slice(-2).map(track=>track.enabled),[true,false]);
    assert.ok(args.videoTrack.enabled&&args.audioTrack.enabled);
    obj.setVideoEnabled(true);
    assert.deepEqual(tracks.slice(-2).map(track=>track.enabled),[true,true]);
    obj.close();
    const base=1_900_000_000;
    let virtual=base;
    const clock=t.mock.method(Date,'now',()=>virtual*1000);
    try {
        for(const [first,second,update] of [[2,6,9],[6,2,9],[9,6,2],[2,undefined,undefined]]){
            virtual=base;
            const session=secs=>({id:'live_1',model:'gpt-live-1.2',store:false,...(secs&&{expires_at:base+secs})});
            ready=session(second);
            const live=await connectLiveVideo({...args,exchange:async q=>({...await args.exchange(q),session:session(first)})});
            try {
                const push=dt=>channel.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'session.updated',session:session(dt)})}));
                push(update); push(120);
                virtual=base+1;
                assert.equal((await live.sample()).state,'unconfirmed');
                virtual=base+2;
                assert.equal((await live.sample()).state,'closed','sample at the earliest deadline, before timers run');
                assert.throws(()=>live.setVideoEnabled(true),/stopped/);
                assert.ok(tracks.slice(-2).every(t=>!t.enabled&&t.readyState==='ended'));
                assert.ok(args.audioTrack.enabled&&args.videoTrack.enabled);
            } finally { live.close(); }
        }
    } finally { clock.mock.restore(); }
    assert.equal(args.videoTrack.readyState,'live');
    const keepAlive=setTimeout(()=>{},1000);
    try{
        for(ready of [{id:'live_2',model:'gpt-live-1.2'},{id:'live_1',model:'gpt-live-1.1'},{id:'live_1'}]){
            await assert.rejects(connectLiveVideo(args),/matching session.started/);
            assert.ok(tracks.slice(-2).every(t=>!t.enabled&&t.readyState==='ended'));
        }
        ready=null;
        await assert.rejects(connectLiveVideo({...args,timeoutMs:10}),{name:'TimeoutError'});
        await assert.rejects(connectLiveVideo({...args,timeoutMs:10,exchange:()=>new Promise(()=>{})}),{name:'TimeoutError'});
    }
    finally{clearTimeout(keepAlive);}
    assert.ok(closed&&tracks.every(x=>x.readyState==='ended'));
});


test('resumed SSE and buffered GET preserve the latest decision after a receipt round trip',async t=>{
    const dir=await folder(t);
    const id='resp_latest';
    const deadlines=['activated','turn_start','updated'].map((reason,i)=>({reason,type:'reasoning_deadline',
        id:'rd_'+i,deadline:new Date(timestamp+i*10000).toISOString()}));
    const call={type:'video_read_call',execution:'server',id:'vid_1',call_id:'vx',file_id:'file_1',
        modalities:['frames'],start_seconds:10,end_seconds:90,status:'completed'};
    const reply={type:'video_read_call_output',id:'videores_1',call_id:'vx',execution:'server',status:'completed'};
    for(const [index,output] of [[deadlines[1]],deadlines,[...deadlines,deadlines[1]],
        [call,{...reply,output:{frames:[{timestamp_seconds:44}]}}],[call,{...reply,output:{audio:{start_seconds:44}}}]].entries()){
        const response={id,object:'response',model:'gpt-6.3-astra',status:'completed',output:[...output,
            {type:'message',id:'msg_out',role:'assistant',status:'completed',content:[{type:'output_text',text:'Ž 東京',annotations:[]}]}]};
        const rows=[];
        for(const stream of [false,true]){
            const api=await sdk(async()=>stream?new Response('data: '+JSON.stringify({type:'response.completed',sequence_number:8,response})+'\n\n',
                {headers:{'content-type':'text/event-stream'}}):Response.json(response));
            let result;
            const old=process.exitCode;
            try{await runInvocation(api,{action:'responses.retrieve',id,request:stream?{stream,starting_after:7}:{}},x=>result=x);}
            finally{process.exitCode=old;}
            const file=join(dir,index+'-'+stream+'.json');
            await writeFile(file,JSON.stringify(result));
            const parsed=JSON.parse(await readFile(file));
            assert.equal(parsed.receipt.resourceId,id);
            rows.push(parsed.receipt.toolEvidence);
        }
        assert.deepEqual(rows[1],rows[0]);
        assert.equal(rows[1].state,[2,4].includes(index)?'review':'observed');
        if(index<2)assert.equal(rows[1].currentDeadline.deadline,output.at(-1).deadline);
        if(index===3){
            assert.deepEqual(rows[1].ranges[0].frameTimes,[44]);
            assert.deepEqual(rows[1].ranges[0].source,{fileId:'file_1',videoId:null});
        }
    }
});

test('local previews redact even a noisy CLI and cannot turn an unsupported preview into a submission',async()=>{
    const {previewCli,estimateAudio}=await import('../openai-local-previews.mjs');
    const seen=[];
    const run=(_file,args,opts)=>{
        seen.push(args);
        assert.equal(opts.env.OPENAI_API_KEY,undefined);
        if(args[0]==='--version')return {status:0,stdout:'openai version 1.66.1'};
        if(args.includes('--help'))return {status:0,stdout:'--file locally --request-file --dry-run'};
        assert.ok(args.includes('--dry-run')||args[0]==='schema'&&args[1]==='check');
        return {status:0,stdout:JSON.stringify(args[0]==='schema'?{status:'checked',local_checks:'passed',structured_outputs:'unchecked'}:
            {method:'POST',path:args.includes('input-tokens')?'/responses/input_tokens':'/responses',dry_run:true,body:{input:'private',private:'private'}})};
    };
    for(const action of ['schema.check','responses.create','responses.inputtokens']){
        const result=await previewCli({action,request:{input:'private'}},process.execPath,run);
        assert.equal(result.dispatched,false);
        assert.equal(result.providerAcceptance,'unverified');
        assert.ok(!JSON.stringify(result).includes('private'));
    }
    await assert.rejects(previewCli({action:'schema.generate',request:{}},process.execPath,run));
    assert.equal(seen.length,9);
    const stop=(_f,args,opts)=>args.includes('--help')?{status:0,stdout:'create'}:run(_f,args,opts);
    await assert.rejects(previewCli({action:'responses.create',request:{}},process.execPath,stop),/unavailable/);
    assert.equal(seen.length,10);
    const clip={source:'file',durationMs:60000,decodedBytes:32000000,sourceBytes:1024};
    const check=(...clips)=>estimateAudio({model:'gpt-6.3-astra',clips});
    assert.equal(check(clip).approximateContextTokens,600);
    assert.equal(check(clip).approximateInputPriceUnits,1200);
    assert.equal(check(clip,{...clip,source:'retained'},{...clip,source:'tool'}).state,'over-limit');
    assert.equal(check({...clip,source:'inline',sourceBytes:50*1024**2+1}).state,'over-limit');
    assert.equal(check({...clip,decodedBytes:null}).state,'unknown');
    assert.equal(check({...clip,durationMs:1200001}).state,'over-limit');
    assert.equal(check({...clip,durationMs:1200000,decodedBytes:64*1024**2}).state,'within-supplied-bounds');
    assert.throws(()=>estimateAudio({model:'unknown',clips:[clip]}));
});

test('general-purpose eligibility checks keep program, project and organization approval distinct',()=>{
    for(const [model,approval,state] of [['gpt-6.3-astra','red','reported-eligible'],['gpt-6.3-astra','blue','unknown'],
        ['gpt-6-sol','blue','reported-eligible'],['other','red','unknown']]){
        const base={organization,project,model,program:'daybreak_blue'};
        const observations=['organization','project','visibility'].map(kind=>({...base,kind,approval,
            source:kind==='visibility'?'models.retrieve':'organization-admin',allowed:true,checkedAt:new Date(timestamp).toISOString()}));
        const result=daybreakAccess({...base,defaultProject:false,observations},timestamp);
        assert.equal(result.state,state);
        assert.equal(result.dispatch,false);
        assert.equal(result.billing.coverage,'unknown');
    }
});

test('receipt group restarts after every durable write and concurrent helpers elect a single first delivery',async t=>{
    const {hash,commitRecords,publishOnce}=await importHelpers();
    const records=['event','delivery','output'].map(k=>({key:hash(k),value:{k,text:'東京 📎'}}));
    const child=async(dir,stop)=>{
        const source=`
            import {hash,publishOnce} from `+JSON.stringify(new URL('../openai-recovery.mjs',import.meta.url).href)+`;
            import {commitRecords} from `+JSON.stringify(new URL('../openai-handoff.mjs',import.meta.url).href)+`;
            let position=0;
            const result=await commitRecords(`+JSON.stringify(dir)+','+JSON.stringify(records)+`,{
                hash,publishOnce,observe:()=>{if(++position===`+stop+`)process.exit(41);}
            });
            process.stdout.write(String(result.size));`;
        return new Promise((ok,fail)=>{
            const c=spawn(process.execPath,['--input-type=module','-e',source],{windowsHide:true,timeout:30000});
            let out='',err='';
            c.stdout.on('data',x=>out+=x);c.stderr.on('data',x=>err+=x);
            c.on('error',fail);
            c.on('close',code=>code===(stop?41:0)?ok(out):fail(Error(String(code)+' '+err)));
        });
    };
    for(let stop=1;stop<=4;stop++){
        const dir=await folder(t);
        await child(dir,stop);
        assert.equal(await child(dir,0),'0');
        for(const row of records)assert.deepEqual(JSON.parse(await readFile(join(dir,row.key+'.json'))),row.value);
    }
    const dir=await folder(t);
    await assert.rejects(commitRecords(dir,[{key:records[0].key,value:{a:'x'.repeat(4194304)}}],{hash,publishOnce}),/explicit export/);
    const results=await Promise.all(Array.from({length:6},()=>child(dir,0)));
    assert.deepEqual(results.sort(),['0','0','0','0','0','3']);
    for(const k of [0,1,2]){
        const testDir=await folder(t);
        await publishOnce(testDir,records[k].key,{different:true});
        await assert.rejects(commitRecords(testDir,records,{hash,publishOnce}),/conflicts/);
        for(const [i,r] of records.entries())if(i!==k)await assert.rejects(readFile(join(testDir,r.key+'.json')),{code:'ENOENT'});
    }
});

async function importHelpers(){
    return {...await import('../openai-handoff.mjs'),...await import('../openai-recovery.mjs')};
}

test('recovery quarantines invalid evidence, corrects one legacy digest and verifies acknowledgement across reads',async t=>{
    const {hash,publishOnce}=await importHelpers();
    const dir=await folder(t),resourceId='resp_legacy',plan={project,resourceId};
    const message={type:'message',id:'msg_x',role:'assistant',status:'completed',content:[{type:'output_text',text:'Sensitive example'}]};
    const response={id:resourceId,object:'response',model:'test',status:'completed',output:[message,message]};
    const client=await sdk(async()=>Response.json(response));
    const prior=structuredClone(response.output),supersedeDigest=hash(prior),key=hash([project,resourceId,null]);
    await assert.rejects(recover(plan,client,dir),/duplicate/);
    const {readdir}=await import('node:fs/promises');
    const [rejected]=await readdir(join(dir,'.rejected'));
    const reason=await readFile(join(dir,'.rejected',rejected),'utf8');
    assert.match(reason,/duplicate/);
    assert.ok(!reason.includes('Sensitive example'));
    await assert.rejects(readFile(join(dir,key+'.json')),{code:'ENOENT'});
    response.output=[{...message,content:[{type:'output_text',text:' \u200b'}]}];
    await assert.rejects(recover(plan,client,dir),/empty/);
    response.output=[message];
    const clean=await folder(t);
    await assert.rejects(recover({...plan,acknowledge:hash(response.output)},client,clean),/Acknowledge/);
    assert.equal((await recover(plan,client,clean)).handoff.first,true);
    await assert.rejects(recover({...plan,supersedeDigest:hash(response.output)},client,clean),/valid handoff/);
    await publishOnce(dir,key,{project,id:resourceId,status:'completed',result:prior});
    await assert.rejects(recover(plan,client,dir),new RegExp(supersedeDigest));
    await assert.rejects(recover({...plan,supersedeDigest:'wrong'},client,dir),/digest/);
    const repaired=await recover({...plan,supersedeDigest},client,dir);
    assert.equal(repaired.supersedes,supersedeDigest);
    assert.equal(repaired.handoff.acknowledged,false);
    assert.deepEqual(JSON.parse(await readFile(join(dir,key+'.json'))).result,prior);
    await assert.rejects(recover({...plan,acknowledge:supersedeDigest},client,dir),/Acknowledge/);
    const {handoff}=await recover({...plan,acknowledge:repaired.handoff.digest},client,dir);
    assert.equal(handoff.first,false);
    assert.equal(handoff.acknowledged,true);
    assert.deepEqual((await recover(plan,client,dir)).handoff,handoff);
    response.output=[{...message,id:'msg_diff'}];
    await assert.rejects(recover({...plan,supersedeDigest},client,dir),/conflicts/);
});

test('GitHub selection never dispatches, empty startup and changing PR patches retain distinct evidence',async()=>{
    const choose={kind:'ci',repository,project};
    const proposal=await runReview(choose,{dir:'.',snapshot:p=>githubSnapshot(p,
        async()=>Response.json({workflow_runs:[run,{...run,id:88,conclusion:'success'}]}),null)});
    assert.equal(proposal.dispatch,false);
    assert.deepEqual(proposal.attempts.map(x=>[x.runId,x.attempt]),[[71,2]]);
    const missing=await githubSnapshot(ci,(url,opts)=>{
        const route=new URL(url).pathname;
        if(route.endsWith('/jobs'))return Response.json({total_count:0,jobs:[]});
        if(route.endsWith('/attempts/2')||route.endsWith('/runs/71'))return Response.json({...run,conclusion:'startup_failure'});
        return git(url,opts);
    },null);
    assert.equal(missing.evidence.missing,'no-jobs-reported');
    assert.equal(missing.evidence.rootCause,'unverified');
    assert.equal(missing.target.runId,71);
    const observe=patch=>githubSnapshot(pr,(url,opts)=>new URL(url).pathname.endsWith('/files')?
        Response.json([{filename:'Ž東京.py',patch}]):git(url,opts),null);
    const [left,right]=await Promise.all(['+1','+2'].map(observe));
    assert.deepEqual(left.evidence,right.evidence);
    assert.notDeepEqual(left.patchDigests,right.patchDigests);
    const patch='@@ -2,2 +4,3 @@\n shared\n-old\n+nový\n+next\n@@ -12 +22 @@\n-final\n+last';
    const cite=(side,line,evidence)=>checkCitation(patch,{side,line,evidence});
    assert.equal(cite('right',5,'nový'),'line-matched');
    assert.equal(cite('left',3,'old'),'line-matched');
    assert.equal(cite('right',22,'last'),'line-matched');
    for(const args of [['right',3,'old'],['right',5,'novy'],['right',6,'nový'],[undefined,4,'shared']])
        assert.equal(cite(...args),'unverified');
    assert.equal(checkCitation(undefined,{line:1,side:'right',evidence:'x'}),'unverified');
});

test('watch restores endpoint and tariff risks and isolates deferrals by context code and date',async t=>{
    const dir=await folder(t),file=join(dir,'model-watch.json');
    const recipe={id:'voice',model:'whisper-1',endpoint:'/v1/audio/translations',region:'EU',service_tier:'auto',projectTier:'fast'};
    const date='2027-01-30',cache={at:timestamp,dates:{[recipe.model]:date}};
    await writeFile(file,JSON.stringify({recipes:[{id:recipe.id,model:recipe.model}]}));
    const inspect=async()=>(await modelWarnings(dir,cache,timestamp+1)).rows[0];
    assert.equal((await inspect()).incompleteContext,true);
    await watchRecipes({recipes:[recipe]},dir,timestamp);
    const row=await inspect();
    assert.equal(row.incompleteContext,false);
    assert.ok(row.notices.length>1);
    const defer={id:recipe.id,model:recipe.model,code:'model',date,until:timestamp+3000};
    await watchRecipes({defer},dir,timestamp);
    const notices=(await inspect()).notices;
    assert.deepEqual(notices.filter(x=>x.deferred).map(x=>x.code),['model']);
    cache.dates[recipe.model]='2027-01-29';
    assert.ok((await inspect()).notices.every(x=>!x.deferred));
    cache.dates[recipe.model]=date;
    await watchRecipes({recipes:[{...recipe,projectTier:'default'}]},dir,timestamp);
    assert.ok((await inspect()).notices.every(x=>!x.deferred));
});

test('local captions preserve Czech names, numbers, times and speaker labels and reject false timing',async()=>{
    const {captions}=await import('../openai-captions.mjs');
    const transcript={duration:62,text:'Vlak 42. Jana Nováková 🌍',segments:[
        {start:0,end:1.12345,speaker:'A',text:'Vlak 42.'},{start:60.9999,end:62,speaker:'B',text:'Jana Nováková 🌍'}]};
    const render=(format='vtt',data=transcript)=>captions({format,transcript:data}).content;
    assert.equal(render(),'WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.123\nA: Vlak 42.\n\n2\n00:01:01.000 --> 00:01:02.000\nB: Jana Nováková 🌍\n\n');
    assert.match(render('srt'),/^1\n00:00:00,000 --> 00:00:01,123/);
    for(const item of [{speaker:null},{text:'other'},{start:1},{start:61.999999},{end:63},{text:'-->'}])
        assert.throws(()=>render('srt',{...transcript,segments:[transcript.segments[0],{...transcript.segments[1],...item}]}));
    assert.throws(()=>render('json'));
});

test('workload identity deadlines detach a waiter without cancelling a neighbour or sending late',async t=>{
    const file=join(await folder(t),'subject.jwt'),now=Math.floor(Date.now()/1000);
    const env={LEGATUS_WIF_PROVIDER:'provider_id',LEGATUS_WIF_ACCOUNT:'account_id',LEGATUS_WIF_PROJECT:project,
        LEGATUS_WIF_TOKEN_FILE:file,OPENAI_API_KEY:'sk-unused-not-a-fallback'};
    await writeFile(file,'e30.'+Buffer.from(JSON.stringify({exp:now+300})).toString('base64url')+'.fixture');
    for(const mode of ['alone','leader','follower']){
        const ready=Promise.withResolvers(),release=Promise.withResolvers(),calls=[];
        let authCount=0,authSignal;
        const client=await projectClient(project,env,async(url,init)=>{
            if(new URL(url).hostname==='auth.openai.com'){
                authCount++;authSignal=init.signal;ready.resolve();
                // Non-cooperative provider. A late reply must not send the expired request.
                await release.promise;
                return Response.json({access_token:'access',token_type:'Bearer',expires_in:360});
            }
            calls.push([new Headers(init.headers).get('authorization'),new Headers(init.headers).get('x-client-request-id')]);
            return Response.json({object:'list',data:[]});
        });
        const controller=new AbortController();
        const ask=(short)=>client.models.list({signal:short?controller.signal:undefined,headers:{'x-client-request-id':short?'early':'other'}})
            .then(()=>true,()=>false);
        const first=ask(mode!=='follower');
        await ready.promise;
        const second=mode==='alone'?null:ask(mode==='follower');
        await new Promise(resolve=>setImmediate(resolve));
        controller.abort();
        const early=mode==='follower'?second:first;
        let timer;
        const state=await Promise.race([early,new Promise(r=>{timer=setTimeout(()=>r('stalled'),750);})]);
        clearTimeout(timer);
        const aborted=authSignal.aborted;
        release.resolve();
        const results=await Promise.all([first,second]);
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(state,false,mode);
        assert.equal(aborted,mode==='alone',mode);
        assert.equal(authCount,1);
        assert.deepEqual(results,mode==='alone'?[false,null]:mode==='leader'?[false,true]:[true,false]);
        assert.deepEqual(calls,mode==='alone'?[]:[['Bearer access','other']]);
    }
});

test('receiver compares the actual RGB channels and a shared-clock deadline, never just a matching label',()=>{
    const source=[{marker:'modrá',sessionId:'live_1',atMs:10,rgb:[0,0,255]},
        {marker:'赤',sessionId:'live_1',atMs:22,rgb:[255,0,0]}];
    const valid=source.map((m,i)=>({...m,rgb:i?[253,3,3]:[1,0,253],atMs:m.atMs+40}));
    const opts={maxChannelDelta:3,maxDelayMs:40};
    const check=(v,opt=opts)=>compareVideoMarkers(source,v,'live_1',opt);
    for(const rgb of [[0,255,255],[0,255,0],[0,4,255],[4,0,255],[0,0,251],['0',0,255],
        [false,0,255],[0,NaN,255],new Array(3),[0,0,255,0],[0,0],undefined]){
        const bad=structuredClone(valid);bad[0].rgb=rgb;
        assert.equal(check(bad).match,false,String(rgb));
    }
    for(const atMs of [9,51])assert.equal(check([{...valid[0],atMs},valid[1]]).match,false);
    assert.equal(check(valid,{}).match,false);
    assert.deepEqual(check(valid),{match:true,scope:'supplied-receiver-samples',samples:2,
        continuousCoverage:false,basis:'markers-and-rgb',timing:'bounded'});
    assert.equal(check(source,{}).match,true);
    for(const o of [{maxChannelDelta:255},{maxChannelDelta:'3'},{maxDelayMs:-1},{maxDealyMs:10},null])
        assert.throws(()=>check(valid,o),/Invalid/);
    const plain=source.map(({rgb,...rest})=>rest);
    assert.throws(()=>compareVideoMarkers(plain,valid,'live_1',opts),/Invalid/);
    assert.throws(()=>compareVideoMarkers([source[0],plain[1]],valid,'live_1'),/Invalid/);
    assert.throws(()=>compareVideoMarkers(new Array(1),valid,'live_1'),/Invalid/);
    assert.equal(compareVideoMarkers([plain[0]],new Array(1),'live_1').match,false);
    const labels=compareVideoMarkers(plain,valid,'live_1');
    assert.equal(labels.match,true);
    assert.equal(labels.basis,'markers-only');
    assert.equal(labels.timing,'order-only');
});

test('tool access errors follow the counted and compacted request without confusing regular failures',async()=>{
    const msg="Updates to 'tools' are not enabled for this organization.";
    const update={type:'configuration_update',tools:{add:[{definition:{type:'function',name:'unused'}}]}};
    const prompt={role:'user',content:'hi'};
    const save=process.exitCode;
    try{
        for(const [action,projected] of [['responses.inputtokens',true],['responses.inputtokens',false],
            ['responses.compact',false],['responses.create',false]]){
            for(const [input,error,status,disabled] of [[[prompt,update],msg,400,true],[[prompt],msg,400,false],
                [[prompt,update],'Other client error',400,false],[[prompt,update],msg,403,false]]){
                let count=0,sent,row;
                const client=await sdk(async(url,opt)=>{
                    count++;sent=JSON.parse(opt.body);
                    return Response.json({error:{message:error,type:'invalid_request_error'}},{status});
                });
                const request={model:'fixture',input,...(projected?{store:false,max_output_tokens:192}:{})};
                process.exitCode=0;
                await runInvocation(client,{action,request,...(projected?{countFromResponse:true}:{})},v=>{row=v;});
                // Standalone compaction rejects history updates even when the project
                // would otherwise support tools. No remote effect or access diagnosis.
                if(action==='responses.compact' && input.includes(update)){
                    assert.equal(count,0);
                    assert.equal(process.exitCode,1);
                    assert.equal(row.dispatch,'not-attempted');
                    assert.match(row.message,/configuration_update/);
                    assert.equal(row.receipt?.dynamicTools,undefined);
                    continue;
                }
                assert.equal(count,1,action);
                assert.deepEqual(sent.input,input);
                if(projected)assert.equal(Object.hasOwn(sent,'store'),false);
                assert.equal(row.httpStatus,status);
                assert.equal(row.kind,'error');
                assert.equal(row.apiMessage,undefined);
                assert.equal(process.exitCode,1);
                if(disabled){
                    assert.deepEqual(row.receipt.dynamicTools,{state:'organization-not-enabled',autoRetry:false});
                    assert.match(row.next,/separate fixed-tools trial/);
                }else assert.equal(row.receipt.dynamicTools,undefined);
            }
        }
    }finally{process.exitCode=save;}
});
