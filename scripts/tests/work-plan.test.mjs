import test from 'node:test';
import assert from 'node:assert/strict';
import {planWork} from '../openai-work-plan.mjs';
import {estimateWork} from '../openai-estimate.mjs';
import {run} from './invoke-fixture.mjs';

const iso=n=>new Date(Date.now()+n*3600000).toISOString();
const scope={organization:'org-1',project:'proj_example'},model='gpt-6.3-astra';
const request={model,input:'Do not echo this prompt. 測試 ❤️',max_output_tokens:2000,service_tier:'default'};
const pricing={model,mode:'standard',perMillion:{input:8,output:40},currency:'USD',source:'reviewed',
    checkedAt:iso(-1),validUntil:iso(50)};
const plan={action:'responses.create',request,scope,expectedFinish:iso(25),pricing,batchPricing:{...pricing,
    mode:'batch',perMillion:{input:4,output:20}},forecast:{inputTokens:1000,outputTokens:20},
    context:{partitioning:'independent-parts',windowTokens:10000},routing:{region:'global'}};
const inspect=changes=>planWork({...plan,...changes});
const alt=(x,kind)=>x.alternatives.find(a=>a.kind===kind);
test('Proposed request shares SDK preflight and compares queue windows, budget, billing and coupled context',async()=>{
    const r=await inspect({});
    assert.equal(r.state,'review');
    assert.equal(JSON.stringify(r).includes(request.input),false);
    assert.equal(r.costs.tokenEstimateUsd,0.0088);
    assert.equal(r.costs.tokenAtOutputLimitUsd,0.088);
    assert.equal(alt(r,'batch').tokenEstimateUsd,0.0044);
    assert.equal(alt(r,'defer-2h').tokenEstimateUsd,0.00616);
    assert.equal(alt(r,'defer-8h').tokenEstimateUsd,0.00528);
    assert.equal(alt(r,'persistent').tokenEstimateUsd,null);
    assert.equal(alt(r,'persistent').deliveryGuaranteed,false);
    const soon=await inspect({expectedFinish:iso(3)});
    assert.equal(alt(soon,'batch').state,'deadline-risk');
    assert.equal(alt(soon,'defer-8h').state,'deadline-risk');
    assert.equal(alt(soon,'defer-2h').state,'candidate');
    const small=await inspect({context:{partitioning:'single-context',windowTokens:3100}});
    assert.ok(small.conflicts.includes('context-overflow'));
    assert.equal(small.context.state,'replan-single-context');
    assert.equal(alt(small,'batch').state,'not-applicable');
    assert.equal((await inspect({freeOnly:true})).state,'blocked');
    assert.equal((await inspect({pricing:{...pricing,validUntil:iso(1)}})).costs.tokenEstimateUsd,null);
    assert.equal((await inspect({request:{...request,service_tier:'auto'}})).costs.tokenEstimateUsd,null);
    assert.equal((await inspect({action:'responses.multiagent.create'})).beta,'responses_multi_agent=v1');
    // Omission is permitted by the API, but alone supplies no task.
    assert.ok((await inspect({request:{...request,input:undefined}})).unresolved.includes('task-input'));
    for(const input of [false,null,13,{}]){
        assert.equal((await inspect({request:{...request,input}})).state,'blocked');
        const reply=await run('responses.create',{...request,input},{},{});
        assert.equal(reply.exit,1);assert.equal(reply.calls.length,0);
    }
    assert.equal((await inspect({request:{...request,stream_id:'str_x'}})).state,'blocked');
    await assert.rejects(inspect({options:{request:{}}}));
    await assert.rejects(inspect({routing:{regoin:'eu'}}));
    const a=await inspect({request:{...request,background:true,tools:[{type:'clock'}],
        reasoning:{experimental:{persistent:{deadline:'24h'}}}}});
    assert.equal(a.effortMode,'persistent',JSON.stringify(a));
    assert.deepEqual(a.costs.missing,['tools','additional-rounds']);
    assert.equal(a.persistent.automaticDiscount,false);
    const b=await inspect({request:{...request,tools:[{type:'clock'}],reasoning:{effort:'max',experimental:{persistent:{deadline:'24h'}}}}});
    assert.equal(b.state,'blocked');
});
test('An enterprise reservation remains paid and is not interchangeable across currencies, modes, deadlines or models',async()=>{
    const reservation={organization:scope.organization,model,eligible:true,source:'internal commitment',start:iso(-1),end:iso(40),
        checkedAt:iso(-0.2),validUntil:iso(30),usdPerMinute:100,sharedUsedUsd:30,peakMinuteUsd:70};
    const evaluate=async (patch={},p={})=>(await inspect({reservation:{...reservation,...patch},...p})).costs.reservation;
    const pass=await evaluate();
    assert.equal(pass.paidWhenIdle,true);assert.equal(pass.peak,'within-estimate');assert.equal(pass.free,false);
    assert.equal(pass.billedAmount,null);
    assert.equal((await evaluate({peakMinuteUsd:70.01})).peak,'overage-risk');
    assert.equal((await evaluate({sharedUsedUsd:undefined})).peak,'unverified');
    for(const change of [{model:model+'-2027-01-01'},{eligible:false},{organization:'org-2'},{end:iso(4)},{currency:'EUR'}])
        assert.equal((await evaluate(change)).state,'not-confirmed');
    for(const patch of [{service_tier:'auto'},{background:true,background_options:{completion_window:'2h'}}])
        assert.equal((await evaluate({}, {request:{...request,...patch}})).state,'not-confirmed');
});
test('Observed visibility cannot override an actual access denial or zero-retention constraint',async()=>{
    const read=(name,id,data)=>run(name,{},{id},Response.json(data,{headers:{'openai-organization':scope.organization,'openai-project':scope.project}}));
    const project=scope.project;
    const modelDetail=await read('models.retrieve',model,{id:model,object:'model',owned_by:'openai',created:1});
    const settings={
        project:await read('admin.projects.retrieve',project,{object:'organization.project',id:project,created_at:1,status:'active'}),
        retention:await read('admin.projects.retention.retrieve',project,{object:'project.data_retention',type:'zero_data_retention'}),
        modelPermissions:await read('admin.projects.modelpermissions.retrieve',project,{object:'project.model_permissions',mode:'deny_list',model_ids:[model]})};
    const first=await inspect({modelDetail,settings,request:{...request,store:true}});
    assert.equal(first.modelVisible,'reported');assert.equal(first.state,'blocked');
    assert.ok(first.conflicts.includes('model-policy-denial'));
    assert.ok(first.unresolved.includes('storage-override'));
    const unpriced=await inspect({modelDetail,settings,request:{...request,store:true},forecast:undefined});
    assert.equal(unpriced.state,'blocked');
    assert.ok(unpriced.conflicts.includes('model-policy-denial'));
    assert.ok(unpriced.unresolved.includes('storage-override'));
    settings.modelPermissions.data.model_ids=[];
    const second=await inspect({modelDetail,settings});
    assert.equal(second.state,'review');assert.deepEqual(second.conflicts,[]);
    settings.modelPermissions.receipt.requestedId='proj_B';modelDetail.receipt.projectId='proj_B';
    const last=await inspect({modelDetail,settings});
    assert.equal(last.modelVisible,'unconfirmed');assert.ok(last.unresolved.includes('project-model-policy'));
});

test('Dynamic tools, references and first-class tools share the same planning controls',async()=>{
    const project=scope.project;
    const hostedTools=await run('admin.projects.hostedtoolpermissions.retrieve',{},{id:project},Response.json({
        project_id:project,web_search:{enabled:false},image_generation:{enabled:true},
        code_interpreter:{enabled:true},file_search:{enabled:true},mcp:{enabled:true}
    },{headers:{'openai-organization':scope.organization,'openai-project':project}}));
    const search={type:'web_search'},msg={role:'user',content:'Find prices.'};
    const settings={hostedTools};
    for(const entry of [{tools:[search]},
        {input:[{type:'additional_tools',role:'developer',tools:[search]},msg]},
        {input:[{type:'configuration_update',tools:{add:[{definition:search}]}},msg]},
        {input:[{type:'configuration_update',tools:{replace:[{reference:search}]}},msg]}]){
        const a=await inspect({settings,request:{...request,...entry}});
        assert.ok(a.conflicts.includes('hosted-tool-denial'),JSON.stringify(a));
        assert.deepEqual(a.costs.missing,['tools','additional-rounds']);
    }
    const ok=await inspect({settings,request:{...request,tools:[{type:'file_search',vector_store_ids:['vs_a']}]}});
    assert.ok(!ok.conflicts.includes('hosted-tool-denial'));
    assert.ok(!ok.unresolved.includes('hosted-tool-policy'));
});

test('Dynamic MCP still has its own data lifetime and exposure even when store is false',async()=>{
    const remote={type:'mcp',server_label:'docs',server_url:'https://example.test/mcp'};
    const msg={role:'user',content:'Read.'};
    for(const tools of [{type:'configuration_update',tools:{add:[{definition:remote}]}},
        {type:'additional_tools',role:'developer',tools:[remote]}]){
        const a=await inspect({request:{...request,store:false,input:[tools,msg]}});
        assert.equal(a.retention.intent.remoteMcp,'separate-provider');
        assert.equal(a.retention.intent.store,false);
        assert.ok(a.unresolved.includes('hosted-tool-policy'));
    }
    const a=await inspect({});
    assert.equal(a.retention.intent.remoteMcp,'not-assessed');
});

test('Plan advice measures the actual UTF-8 input boundary and checks a count projection without disclosing or sending text',async()=>{
    for(const n of [1024**2,1024**2+1]){
        const input='Ž'.repeat(1024**2/2)+(n%2?'!':'');
        const result=await inspect({request:{...request,input}});
        const info=result.inputCounting;
        assert.equal(info.local.bytes,n);
        assert.equal(info.basis,'declared-forecast');
        assert.equal(info.local.fullRequest,false);
        assert.deepEqual(info.local.methods,n===1024**2?['tokens.local','cli.tokens']:['tokens.local']);
        assert.equal(info.api.action,'responses.inputtokens');
        assert.equal(info.api.state,'projection-checked');
        assert.equal(info.api.requiresPermission,true);
        assert.equal(info.serverRequest,false);
        assert.equal(info.billedUsage,false);
        assert(!JSON.stringify(result).includes(input.slice(0,20)));
    }
    const parts=await inspect({request:{...request,input:[{role:'user',content:'hi'}]}});
    assert.deepEqual(parts.inputCounting.local.methods,[]);
    const different=await inspect({request:{...request,context_management:[{type:'compaction',compact_threshold:12000}]}});
    assert.equal(different.inputCounting.api.state,'review-input-and-routing');
});

test('A Flex comparison requires a listed family and separately dated rates. It never inherits a Batch discount',async()=>{
    const check=async (model,card)=>alt(await inspect({request:{...request,model},
        pricing:{...pricing,model},flexPricing:card&&{...pricing,model,mode:'flex',perMillion:{input:3,output:25},...card}}),'flex');
    const row=await check('gpt-5.4',{});
    assert.equal(row.state,'candidate');
    assert.equal(row.tokenEstimateUsd,0.0035);
    assert.equal(row.availability,'wind-down');
    assert.equal(row.automaticRetry,false);
    assert.equal(row.deliveryGuaranteed,false);
    for(const name of ['gpt-6.3-astra','gpt-6.2-sol','gpt-6.2-astra','unlisted'])
        assert.equal((await check(name,{})).state,'not-applicable');
    for(const card of [undefined,{mode:'batch'},{validUntil:iso(2)},{model:'gpt-5.5'}]){
        const option=await check('gpt-5.4',card);
        assert.equal(option.state,'support-unconfirmed');
        assert.equal(option.tokenEstimateUsd,null);
    }
});

test('An omitted forecast preserves the input counter projection without inventing token evidence',async()=>{
    const input=[{role:'user',content:'Příliš žluťoučký kůň. 測試 ❤️'}];
    for(const action of ['responses.create','responses.multiagent.create']){
        const minimal={action,scope,request:{model:'gpt-6-luna',input,max_output_tokens:128,service_tier:'default',store:false}};
        const r=await planWork(minimal);
        assert.equal(r.state,'review');
        assert.equal(r.accepted,'unverified');
        assert.equal(r.dispatch,false);
        assert.equal(r.executionAuthorized,false);
        assert.equal(r.inputCounting.basis,'not-supplied');
        assert.match(r.inputCounting.next,/forecast\.inputTokens.*forecast\.outputTokens/);
        assert.equal(r.inputCounting.serverRequest,false);
        assert.equal(r.inputCounting.api.action,action.replace('.create','.inputtokens'));
        assert.equal(r.inputCounting.api.state,'projection-checked');
        assert.equal(r.inputCounting.api.requiresPermission,true);
        assert.deepEqual(r.inputCounting.local.methods,[]);
        assert.equal(r.recovery.localSaveRequired,true);
        assert.ok(!JSON.stringify(r).includes(input[0].content));
        for(const issue of ['token-forecast','capacity-or-queue','context-window','incomplete-estimate'])
            assert.ok(r.unresolved.includes(issue),issue);
        const priced=await planWork({...minimal,forecast:{inputTokens:28,outputTokens:0}});
        assert.equal(priced.inputCounting.basis,'declared-forecast');
        assert.ok(!priced.unresolved.includes('token-forecast'));
    }
    assert.throws(()=>estimateWork({model,mode:'standard'}),/estimated input\/output/);
});

test('Neither a price card nor a reservation, output ceiling or generous limits substitute for a forecast',async()=>{
    const reservation={organization:scope.organization,model,eligible:true,source:'commitment',start:iso(-1),end:iso(40),
        checkedAt:iso(-0.2),validUntil:iso(30),usdPerMinute:100,sharedUsedUsd:30,peakMinuteUsd:70};
    const capacity={...scope,model,rpm:500,tpm:500000,sharedQueueInputTokens:100000,rpmUsed:0,tpmUsed:0,sharedQueueUsed:0,
        source:'plan',mode:'standard',scopeConfirmed:true,checkedAt:iso(-1),validUntil:iso(30)};
    const changes={reservation,capacity,otherCosts:[{kind:'other',usd:0.31,source:'declared',checkedAt:iso(-1),validUntil:iso(30)}]};
    const positive=await inspect(changes);
    assert.equal(positive.costs.tokenEstimateUsd,0.0088);
    assert.equal(positive.context.fitsEstimate,true);
    assert.equal(positive.costs.reservation.peak,'within-estimate');
    const r=await inspect({...changes,forecast:undefined});
    assert.equal(r.state,'review');
    assert.equal(r.costs.knownOtherUsd,0.31);
    assert.equal(r.costs.dailyCoverage,'unknown');
    assert.equal(r.costs.reservation.peak,'unverified');
    for(const k of ['tokenEstimateUsd','tokenAtOutputLimitUsd','subtotalUsd'])assert.equal(r.costs[k],null,k);
    assert.deepEqual(r.context,{state:'unverified',reason:'missing-forecast'});
    assert.deepEqual(r.capacity,[]);
    assert.deepEqual(r.inputCounting.local.methods,['tokens.local','cli.tokens']);
    for(const kind of ['standard','batch','defer-2h','defer-8h','persistent']){
        const row=alt(r,kind);
        assert.equal(row.state,'needs-forecast',kind);
        assert.equal(row.requiresNewEstimate,true);
        assert.equal(row.tokenEstimateUsd,null);
        assert.ok(row.queueFit==null);
        assert.equal(row.deliveryGuaranteed,false);
    }
    const short=await inspect({forecast:undefined,expectedFinish:iso(3)});
    assert.equal(alt(short,'defer-8h').state,'deadline-risk');
    assert.equal(alt(short,'defer-8h').timeFit,'too-short');
    assert.equal(alt(short,'defer-2h').state,'needs-forecast');
    const coupled=await inspect({forecast:undefined,request:{...request,previous_response_id:'resp_example'}});
    assert.equal(alt(coupled,'batch').state,'not-applicable');
    assert.ok(coupled.costs.missing.includes('additional-rounds'));
});

test('Missing tokens do not suppress independent blocks, deadline warnings, retention or service scope',async()=>{
    const base={forecast:undefined};
    const free=await inspect({...base,freeOnly:true});
    assert.equal(free.state,'blocked');
    assert.ok(free.unresolved.includes('no-guaranteed-free-reservation'));
    const mismatch=await inspect({...base,options:{projectHint:'proj_other'}});
    assert.equal(mismatch.state,'blocked');
    assert.ok(mismatch.conflicts.includes('project-hint-conflict'));
    const queued=await inspect({...base,expectedFinish:iso(1),request:{...request,background:true,background_options:{completion_window:'2h'}}});
    assert.ok(queued.unresolved.includes('completion-window-may-exceed-deadline'));
    assert.ok(queued.unresolved.includes('temporary-recovery-window'));
    const modelDetail=await run('models.retrieve',{},{id:model},Response.json({
        id:model,object:'model',owned_by:'openai',created:1,shutdown_date:'2020-01-01'
    },{headers:{'openai-organization':scope.organization,'openai-project':scope.project}}));
    for(const forecast of [plan.forecast,undefined]){
        const retired=await inspect({forecast,modelDetail});
        assert.equal(retired.state,'blocked');
        assert.ok(retired.conflicts.includes('retired-model'));
        assert.ok(retired.warnings.includes('review-model-lifecycle'));
    }
    assert.deepEqual((await inspect({...base,request:{...request,stream_id:'str_x'}})).conflicts,['local-request-preflight']);
    const op=await planWork({action:'models.list',scope,request:{}});
    assert.equal(op.scope,'operation-only');
    assert.equal(op.dispatch,false);
    assert.equal(op.inputCounting,undefined);
});

test('Explicit malformed forecasts never enter the no-forecast branch or echo supplied data',async()=>{
    for(const [forecast,field] of [[null,'forecast'],[[],'forecast'],['private','forecast'],[{},'forecast.inputTokens'],
        [{inputTokens:1},'forecast.outputTokens'],[{inputTokens:0,outputTokens:5},'forecast.inputTokens'],
        [{inputTokens:'private',outputTokens:1},'forecast.inputTokens'],[{inputTokens:1,outputTokens:-1},'forecast.outputTokens'],
        [{inputTokens:1,outputTokens:1.2},'forecast.outputTokens'],[{inputTokens:2**53,outputTokens:1},'forecast.inputTokens'],
        [{...plan.forecast,multiStep:true},'forecast.multiStep'],[{...plan.forecast,singleRequest:false},'forecast.singleRequest'],
        [{...plan.forecast,singleRequest:1},'forecast.singleRequest'],[{...plan.forecast,multi_step:true},'forecast.multiStep']]){
        await assert.rejects(inspect({forecast}),e=>e.message.includes(field)&&!e.message.includes('private'));
    }
    await assert.rejects(inspect({scope:{project:'proj_example'}}),/scope\.organization/);
    await assert.rejects(inspect({scope:{organization:'org-example'}}),/scope\.project/);
    await assert.rejects(inspect({forecats:plan.forecast,forecast:undefined}));
    const compatible=await inspect({forecast:{...plan.forecast,single_request:true,multi_step:false}});
    const canonical=await inspect({forecast:{...plan.forecast,singleRequest:true,multiStep:false}});
    assert.deepEqual({...compatible,checkedAt:null},{...canonical,checkedAt:null});
    for(const [key,value] of [['single_request',false],['multi_step',true]]){
        const forecast={...plan.forecast,singleRequest:true,multiStep:false,[key]:value};
        await assert.rejects(inspect({forecast}),e=>e.message.includes('forecast.'+key));
    }
});
