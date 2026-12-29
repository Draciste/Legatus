import test from 'node:test';
import assert from 'node:assert/strict';
import {planWork} from '../openai-work-plan.mjs';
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
