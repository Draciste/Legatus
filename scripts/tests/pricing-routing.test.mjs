import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {estimateWork} from '../openai-workbench.mjs';
import {tierEvidence} from '../openai-contracts.mjs';
import {reviewRecipes} from '../openai-review.mjs';
import {platformRefresh,modelWarnings,watchRecipes,withLifecycle,discoverFunding} from '../openai-watch.mjs';
import {fundingReview} from '../openai-funding.mjs';

const model='gpt-6.3-astra',now=Date.parse('2026-12-28T23:59:45Z'),stamp='2026-12-28T23:59:43Z';
const estimate=(x={})=>estimateWork({model,mode:'standard',service_tier:'default',forecast:{singleRequest:true,input_tokens:272000,output_tokens:10000},
    pricing:{model,mode:'standard',source:'reviewed',checkedAt:'2026-12-27T00:00:00Z',validUntil:'2026-12-28T00:00:00Z',
        perMillion:{input:8,output:40},currency:'USD'},...x});

test('Fast aliases match the price card and recorded effective service only for listed models',()=>{
    for(const id of [model,'gpt-6.2-sol','gpt-6-astra','gpt-6-luna','gpt-5.4-mini','gpt-5.4-2026-03-05']){
        const pricing={model:id,mode:'fast',perMillion:{input:8,output:40},source:'test',currency:'USD',checkedAt:stamp};
        for(const [mode,service_tier] of [['fast','priority'],['priority','fast']]){
            const p={model:id,mode,service_tier,pricing},r={};
            assert.equal(estimate(p).estimatedTokenCost,2.576);
            tierEvidence(r,p,{service_tier:mode});
            assert.equal(r.serviceTier.state,'matched');
            assert.equal(r.serviceTier.requested,service_tier);
            assert.equal(r.serviceTier.reported,mode);
            assert.equal(estimate({...p,reportedServiceTier:'default'}).estimatedTokenCost,null);
            assert.equal(estimate({...p,service_tier:'auto'}).tokenBudget.amount,null);
        }
    }
    const r={};
    tierEvidence(r,{model:'gpt-6.3-astra-extra',service_tier:'priority'},{service_tier:'fast'});
    assert.equal(r.serviceTier.state,'mismatch');
    assert.equal(estimate({model:'other',mode:'fast',service_tier:'priority'}).planValidation,'invalid-forecast');
});

test('regional pricing distinguishes support, a global base and the effective token estimate',()=>{
    assert.equal(estimate().routing.scope,'global-only');
    for(const region of ['eu','Europe',' EU ','eu.api.openai.com']){
        const e=estimate({region,fedRAMP:true});
        assert.equal(e.globalBaseTokenCost,2.576);
        assert.equal(e.estimatedTokenCost,2.8336);
        assert.equal(e.routing.dispatchRegionChanged,false);
    }
    assert.equal(estimate({privateInference:true}).estimatedTokenCost,3.6064);
    for(const patch of [{regionalProcessing:true},{region:'US',privateInference:true},{region:'US',regionalProcessing:false},
        {region:'eu',endpoint:'https://us.api.openai.com/v1/responses'},{region:'Earth'},{private_inference:true},{fedRAMP:1}]){
        const e=estimate(patch);
        assert.deepEqual([e.planValidation,e.globalBaseTokenCost,e.estimatedTokenCost,e.tokenBudget.amount],['unverified-route',2.576,null,null]);
    }
    const future={model,mode:'standard',source:'test',currency:'USD',perMillion:{input:8,output:40},
        checkedAt:new Date(Date.now()-10000).toISOString(),validUntil:new Date(Date.now()+60000).toISOString()};
    assert.equal(estimate({pricing:future}).tokenBudget.amount,2.576);
    assert.equal(estimate({pricing:future,expectedFinish:new Date(Date.now()+70000).toISOString()}).tokenBudget.amount,null);
    const codes=(m,region,tier,tools)=>reviewRecipes({recipes:[{id:'one',model:m,region,service_tier:tier,tools}]}).recipes[0].issues.map(x=>x.code);
    for(const name of ['gpt-6-astra','gpt-6-sol'])assert.ok(codes(name,'EU','priority').includes('eu-fast-unavailable'));
    assert.deepEqual(codes(model,'EU','fast'),[]);
    assert.deepEqual(codes('gpt-6.1-sol','EU','ultrafast'),[]);
    assert.ok(codes('gpt-6.2-sol','EU','ultrafast').includes('ultrafast-region-unavailable'));
    for(const r of ['Australia','jp','in.api.openai.com']){
        assert.deepEqual(codes('gpt-6-luna',r,'default',[{type:'function'}]),[]);
        assert.ok(codes('gpt-6-luna',r,'default',[{type:'web_search'}]).includes('regional-hosted-tools-unavailable'));
    }
});

test('an omitted date, explicit withdrawal, actual refresh error and a family warning stay distinct after reload',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'legatus-日-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const endpoints=['/audio/translations','/v1/audio/translations','https://api.openai.com/v1/audio/translations',
        'https://api.openai.com.example/v1/audio/translations','/audio/transcriptions','https://token@api.openai.com/v1/audio/translations'];
    const r=reviewRecipes({recipes:endpoints.map((endpoint,i)=>({endpoint,model:'x',id:'r'+i}))}).recipes;
    assert.deepEqual(r.map(s=>s.issues.some(x=>x.code==='endpoint')),[true,true,true,false,false,false]);
    assert.ok(!JSON.stringify(r).includes('token@'));
    const recipes=[{id:'a',model:'x',endpoint:endpoints[2],region:'global'},
        {id:'b',model:'ft:gpt-4o-mini-2024-07-18:org::test'},
        {id:'c',model:'tts-1-hd-1106'},{id:'d',model:'gpt-5.4-mini',region:' EU ',service_tier:'priority'}];
    await watchRecipes({recipes},dir,now);
    assert.deepEqual(JSON.parse(await readFile(join(dir,'model-watch.json'))).recipes,recipes);
    const refresh=(old,at,row='')=>platformRefresh(dir,old,null,at,async path=>{
        assert.equal(path,'docs/deprecations.md');
        return '| Shutdown date | Affected models | Status |\n| June 1, 2027 | `y` | shutdown |\n'+row;
    });
    let old={dates:{x:'2027-01-02'},at:now-5000};
    old=await refresh(old,now);
    old=await refresh(old,now+1);
    const fail=await platformRefresh(dir,old,null,now+2,async()=>{throw Error();});
    assert.ok(fail.error);
    assert.deepEqual(fail.omitted.x,{date:'2027-01-02',at:now-5000});
    const result=await modelWarnings(dir,old,now+3);
    const [a,b,c,d]=result.rows;
    assert.equal(result.fresh,false);
    assert.equal(a.notices[0].source,'last-known');
    assert.equal(a.notices[0].timing,'unknown');
    assert.equal(b.date,'2027-01-14');
    assert.equal(c.date,null);
    assert.equal(c.notices[0].code,'family-risk');
    assert.equal(d.date,'2027-01-11');
    await writeFile(join(dir,'cache.json'),JSON.stringify({platform:old}));
    const plan=await withLifecycle({model:'x'},dir,now+3);
    assert.ok(!Object.hasOwn(plan,'modelObservation'));
    assert.ok(estimate(plan).planningWarnings.includes('retirement-record-omitted'));
    const withdrawn=await refresh(old,now+4,'| — | `x` | Withdrawn |');
    assert.ok(!withdrawn.omitted);
    assert.ok((await modelWarnings(dir,withdrawn,now+5)).rows[0].notices.some(n=>n.timing==='withdrawn'));
    const next=await refresh(old,now+4,'| January 6, 2027 | `x` | shutdown |');
    assert.equal((await modelWarnings(dir,next,now+5)).rows[0].date,'2027-01-06');
});

const org='org_test',project='p1',validUntil='2026-12-29T00:00:40Z';
const input={workload:'platform',scope:{organization:org,project},request:{model:'gpt-6-luna',input:'private',max_output_tokens:3},
    sharing:{project,organization:org,enabled:true,eligible:true,tier:'Build',checkedAt:stamp,validUntil},
    panel:{organization:org,organizationAfter:org,loaded:true,checkedAt:stamp,label:'Zbývající kredit',value:'4,00 USD',currency:'USD'},
    freeOnly:true,inputTokens:5,observations:[{kind:'daily-sharing',source:'panel',modelGroup:'first',unit:'tokens',remaining:8,
        available:true,evidence:'observed',scopeId:project,checkedAt:stamp,validUntil}]};
test('request-level daily credit review separates token groups, limits, UTC windows and a paid overrun',()=>{
    const check=(patch={},at=now)=>fundingReview({...input,...patch},at);
    const good=check();
    assert.equal(good.dailyCoverage.state,'estimated-fit');
    assert.equal(good.dailyCoverage.qualification.ceiling,250000);
    assert.equal(good.dailyCoverage.observedTokens,8);
    assert.equal(good.freeOnly.state,'review-required');
    assert.equal(good.freeOnly.dispatchAuthorized,false);
    assert.ok(!JSON.stringify(good).includes('private'));
    assert.equal(check({inputTokens:6}).dailyCoverage.state,'exceeds-allowance');
    for(const patch of [{request:{...input.request,model}},{request:{...input.request,model:'ft:gpt-6-luna:org::id'}},
        {request:{...input.request,model:'gpt-6.2-sol'}},{request:{...input.request,tools:[{type:'web_search'}]}},
        {sharing:{...input.sharing,project:'p2'}},{sharing:{...input.sharing,enabled:false}},{inputTokens:0},
        {expectedFinish:'2026-12-29T01:00:00+01:00'},{action:'evals.create'},{observations:[{...input.observations[0],remaining:250001}]}]){
        const v=check(patch);
        assert.equal(v.freeOnly.state,'blocked');
        assert.equal(v.dailyCoverage.state,'unknown');
        assert.equal(v.observations[0].eligibleEstimateFits,null);
    }
    const second=check({request:{...input.request,model:'gpt-5.6-terra'},sharing:{...input.sharing,tier:'Grow'},
        observations:[{...input.observations[0],modelGroup:'second'}]});
    assert.equal(second.dailyCoverage.qualification.ceiling,10000000);
    assert.equal(second.dailyCoverage.state,'estimated-fit');
    assert.equal(check({},Date.parse('2026-12-29T00:00:00Z')).freeOnly.state,'blocked');
    const promo={organization:org,checkedAt:stamp,offer:{claimable_credit_amount_usd:'50.12'},benefit:{period_credit_amount_usd:'200'}};
    assert.deepEqual(check({preview:promo}).promotion.observations.map(r=>r.usd),[50.12,200]);
    assert.equal(check({preview:promo}).organizationBalance.remaining,4);
    assert.equal(check({preview:promo,panel:undefined}).organizationBalance.remaining,null);
    assert.equal(check({preview:{...promo,organization:'other'}}).promotion.observations.length,0);
});

test('balance schema discovery follows bounded local aliases and intersections without invoking candidates',()=>{
    const path='/organization/api_credit_balance';
    const types={organization:{type:'string'},asOf:{type:'string',format:'date-time'},remaining:{type:'number'},currency:{type:'string'}};
    const ref={$ref:'#/components/schemas/Balance'};
    const core={type:'object',properties:types,required:Object.keys(types)};
    const count=(schema,entry=core)=>{
        const doc={paths:{[path]:{get:{responses:{200:{content:{'application/json':{schema}}}}}}},components:{schemas:{Balance:entry}}};
        const d=discoverFunding({schema:doc});
        assert.equal(d.automaticInvocation,false);
        return d.candidates.length;
    };
    assert.equal(count(ref),1);
    assert.equal(count({allOf:[ref,{type:'object'}]}),1);
    assert.equal(count({allOf:[{type:'object',required:core.required},{properties:types}]}),1);
    for(const s of [ref,{...core,required:['asOf']},{...core,anyOf:[{}]},{...core,$ref:'https://example.test/other'},
        {allOf:[core,{properties:{remaining:{type:'string'}}}]},{...core,properties:{...types,asOf:{type:'string'}}}]){
        assert.equal(count(ref,s),0);
    }
});
