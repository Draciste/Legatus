import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {buildClient,runInvocation} from '../openai-agents.mjs';
import {reviewCosts} from '../openai-review.mjs';
import {cacheComparison,collectCosts} from '../openai-paired.mjs';
import {estimateWork} from '../openai-workbench.mjs';
import {balanceCapabilities,fundingReview} from '../openai-funding.mjs';
import {modelWarnings,platformRefresh,retirementTable,scanFunding,watchRecipes,withLifecycle} from '../openai-watch.mjs';
import {needsRefresh,refresh,status} from '../update/cli.mjs';
import {day} from '../update/core.mjs';

const model='gpt-6.2-sol',organization='org_fixture',projectId='proj_a';
const checkedAt='2026-12-25T13:00:00Z',now=Date.parse(checkedAt);
const sdk=handler=>buildClient('sk-local-fixture',new URL('../agents-sdk/',import.meta.url),handler,'admin-local');
async function folder(t){
    const dir=await mkdtemp(join(tmpdir(),'legatus-finance-'));
    t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:4}));
    return dir;
}
const save=(dir,file,value)=>writeFile(join(dir,file),JSON.stringify(value));
const tool={type:'function',name:'sum'};
const longPerMillion={input:4,cachedInput:0.2,output:15,cacheWrite30m:5,cacheWrite12h:10};
function pair(mode='configuration-update',after=272100){
    const prices={model,currency:'USD',input:2,cached:0.1,output:10,write30m:2.5,write12h:5,longPerMillion:{...longPerMillion}};
    const run=(id,n,cached,change)=>{
        const request={model,input:[{role:'user',content:'two plus two'}],service_tier:'default'};
        if(change&&mode==='static-tools')request.tools=[{...tool}];
        else if(change)request.input.push({type:'configuration_update',tools:{add:[{definition:{...tool}}]}});
        const response={model,id,service_tier:'default',status:'completed',
            output:[{id:'msg_x',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'4'}]}],
            usage:{input_tokens:n,output_tokens:1,total_tokens:n+1,input_tokens_details:{cached_tokens:cached,cache_write_tokens:0}}};
        return {request,response};
    };
    return {mode,prices,expected:'4',runs:[run('resp_one',271900,1024,false),run('resp_two',after,2048,true)]};
}

test('paired cost crosses the full input threshold on each side including cache hits and writes',()=>{
    for(const mode of ['configuration-update','static-tools']){
        for(const [input,amount,delta] of [[272100,1.0806326,0.5387682],[272000,0.5401188,-0.0017456],[272001,1.0802366,0.5383722]]){
            const plan=pair(mode,input);
            const {pairs:[p],actualBill}=cacheComparison(plan);
            assert.deepEqual([p.control.costUSD,p.changed.costUSD,p.estimatedCostDeltaUSD,actualBill],
                [0.5418644,amount,delta,null]);
            delete plan.prices.longPerMillion;
            const short=cacheComparison(plan);
            assert.equal(short.pairs[0].estimatedCostDeltaUSD,input===272000?delta:null);
            assert.equal(short.warnings.includes('long-context-rate-required'),input>272000);
        }
        const writes=pair(mode);
        Object.assign(writes.runs[1].response.usage.input_tokens_details,{cache_write_tokens:1000,
            cache_write_tokens_details:{ttl_30m_tokens:400,ttl_12h_tokens:600}});
        assert.equal(cacheComparison(writes).pairs[0].changed.costUSD,1.0846326);
        delete writes.prices.longPerMillion.cacheWrite12h;
        assert.equal(cacheComparison(writes).pairs[0].estimatedCostDeltaUSD,null);
    }
});

test('paired trials flag common tier drift and mismatched cards and reject variant changes across repeats',()=>{
    for(const change of [p=>p.runs.forEach(x=>x.response.service_tier='fast'),p=>p.prices.service_tier='fast',p=>p.prices.mode='fast']){
        const plan=pair();
        change(plan);
        const row=cacheComparison(plan);
        assert.equal(row.pairs[0].estimatedCostDeltaUSD,null);
        assert.ok(row.warnings.includes('service-tier-conflict'));
        assert.equal(row.pairs[0].cachedDelta,1024);
    }
    const repeated=pair();
    const more=structuredClone(repeated.runs);
    more.forEach(x=>x.response.id+='_repeat');
    repeated.runs.push(...more);
    assert.equal(cacheComparison(repeated).pairs.length,2);
    more[1].request.input[1].tools.add[0].definition.name='divide';
    assert.throws(()=>cacheComparison(repeated),/Unmatched/);
    const early=pair();
    early.runs[1].request.input.reverse();
    assert.throws(()=>cacheComparison(early),/same history/);
    const removal=pair();
    removal.runs[1].request.input[1].tools={remove:[tool]};
    assert.throws(()=>cacheComparison(removal),/same history/);
    removal.runs.forEach(x=>x.request.tools=[tool]);
    assert.equal(cacheComparison(removal).pairs.length,1);
    removal.runs[1].request.input[1].tools={replace:[]};
    assert.equal(cacheComparison(removal).pairs.length,1);
});

test('older split cards require long rates above the threshold and preserve short-only model variants',()=>{
    for(const model of ['gpt-5.4','gpt-5.5','gpt-5.4-pro-2026-03-05','gpt-5.5-pro']){
        const plan={model,mode:'standard',forecast:{inputTokens:300000,outputTokens:10000},
            pricing:{model,mode:'standard',currency:'USD',source:'fixture',checkedAt,perMillion:{input:5,output:30}}};
        assert.equal(estimateWork(plan).estimatedTokenCost,null);
        plan.pricing.longPerMillion={input:10,output:45};
        assert.equal(estimateWork(plan).estimatedTokenCost,3.45);
        assert.equal(estimateWork({...plan,pricing:{...plan.pricing,longThresholdTokens:300000}}).estimatedTokenCost,null);
        delete plan.pricing.longPerMillion;
        plan.model=plan.pricing.model='gpt-5.4-mini';
        assert.equal(estimateWork(plan).estimatedTokenCost,1.8);
    }
});

test('unknown tool kinds stop before SDK transport for definitions, references, removals and nested tools',async()=>{
    const sent=[],before=process.exitCode;
    const client=await sdk(async(_url,init)=>{
        sent.push(JSON.parse(init.body));
        return Response.json({...pair().runs[1].response,object:'response'});
    });
    const call=async tools=>{
        let row;
        try{
            await runInvocation(client,{action:'responses.create',request:{model,input:[{type:'configuration_update',tools}]}},v=>{row=v;});
            return row;
        }finally{process.exitCode=before;}
    };
    const bad={type:'not_a_tool'};
    for(const tools of [{add:[{definition:bad}]},{replace:[{reference:bad}]},{remove:[bad]},
        {add:[{definition:{type:'namespace',name:'math',tools:[bad]}}]},{remove:[{type:'video_read'}]},
        {add:[{definition:{type:'local_shell'}}]},{add:[{reference:tool,unknown:bad}]},{add:[{reference:{...tool,namespace:42}}]}]){
        const row=await call(tools);
        assert.deepEqual([row.stage,row.dispatch,sent.length],['preflight','not-attempted',0]);
    }
    const supported=[{add:[{definition:tool}]},{remove:[tool]},{replace:[{reference:{type:'web_search_2025_08_26'}}]},
        {replace:[]},{add:[{definition:{type:'video_read',execution:'server'}}]}];
    for(const tools of supported)await call(tools);
    assert.deepEqual(sent.map(q=>q.input[0].tools),supported);
    const plan=pair('static-tools');
    plan.runs[1].request.tools=[bad];
    assert.throws(()=>cacheComparison(plan));
});

const reader={surface:'mcp',version:'v2',name:'get_organization_api_credit_balance',annotations:{readOnlyHint:true},
    outputSchema:{type:'object',properties:{organization:{type:'string'},currency:{type:'string'},remaining:{type:'number'},
        asOf:{type:'string',format:'date-time'}},required:['organization','currency','remaining','asOf']}};
const grant={kind:'platform-grant',scopeId:organization,source:'billing',evidence:'observed',checkedAt,
    validUntil:'2026-12-25T13:01:00Z',expiresAt:'2026-12-26T00:00:00Z',grantId:'G',unit:'USD',remaining:7,available:true};
const funds={workload:'platform',scope:{organization,project:projectId},unit:'USD',estimatedAmount:5,
    capabilities:[reader],panel:{loaded:true,organization,organizationAfter:organization,checkedAt,
        label:'Zbývající kredit',value:'12,50\u00a0US$',currency:'USD'},
    comparison:{organization,authorized:true,asOf:checkedAt,currency:'USD',remaining:1,
        surface:reader.surface,name:reader.name,version:reader.version},observations:[grant]};
test('an authorized balance conflict withdraws USD and grant eligibility without losing the source amounts',()=>{
    for(const remaining of [1,0,-0.5]){
        const result=fundingReview({...funds,comparison:{...funds.comparison,remaining}},now);
        assert.equal(result.comparison.state,'conflict');
        assert.equal(result.organizationBalance.state,'unknown');
        assert.deepEqual(result.observations.map(r=>[r.remaining,r.availability,r.eligibleEstimateFits]),
            [[7,'conflicting',null],[12.5,'conflicting',null]]);
    }
    for(const change of [{remaining:12.5},{organization:'org_other'},{authorized:false}]){
        const result=fundingReview({...funds,comparison:{...funds.comparison,...change}},now);
        assert.deepEqual(result.observations.map(r=>r.eligibleEstimateFits),[true,true]);
        assert.equal(result.comparison.state,change.remaining===12.5?'matched':'unverified');
    }
});

test('duplicate read-only and revoked declarations cannot validate a reader in either order',()=>{
    const revoked={...reader,annotations:{readOnlyHint:false}};
    for(const capabilities of [[reader,revoked],[revoked,reader],[reader,{...reader,outputSchema:{}}]]){
        const result=fundingReview({...funds,capabilities},now);
        assert.deepEqual(result.capabilities.candidates,[]);
        assert.equal(result.comparison.state,'unverified');
    }
    assert.equal(balanceCapabilities([reader,structuredClone(reader)]).candidates.length,1);
    assert.equal(balanceCapabilities([reader,{...revoked,version:'v1'}]).candidates.length,1);
});

test('completed cost pagination is distinct from full daily coverage and a matching amount',async()=>{
    const startTime=Date.UTC(2026,11,18)/1000,seconds=86400;
    const plan={organization,projectId,startTime,endTime:startTime+3*seconds};
    async function read(kind){
        let page=0;
        const client=await sdk(async url=>{
            const i=page++,q=new URL(url).searchParams,token=n=>kind==='opaque'?'Z2Vu/'+n+'+=':'cursor_'+n;
            assert.equal(q.get('bucket_width'),'1d');
            assert.equal(q.get('page'),i?token(i):null);
            const more=i<(kind==='missing'?1:kind==='merged'?0:2);
            const result={object:'organization.costs.result',project_id:projectId,api_source:'agents_api',
                model_family:'gpt-6',completion_window:'8h',amount:{currency:'usd',value:[1.71,-0.56,0.07][i]},
                list_amount:{currency:'usd',value:1}};
            return Response.json({object:'page',has_more:more,next_page:more?token(i+1):null,
                data:[{object:'bucket',start_time:startTime+i*seconds,end_time:kind==='merged'?plan.endTime:startTime+(i+1)*seconds,
                    results:kind==='empty'?[]:[result]}]},{headers:{'openai-organization':organization}});
        });
        return collectCosts(plan,client);
    }
    for(const kind of ['missing','empty']){
        const result=await read(kind);
        assert.deepEqual([result.complete,result.state,result.amount],[false,'unknown',null]);
        assert.equal(result.paginationComplete,true);
        assert.ok(result.issues.includes(kind==='empty'?'no-matching-rows':'incomplete-window'));
    }
    await assert.rejects(read('merged'),/daily width/);
    const ok=await read('full');
    assert.equal((await read('opaque')).amount,1.22);
    assert.deepEqual([ok.pageCount,ok.paginationComplete,ok.complete,ok.amount,ok.difference],[3,true,true,1.22,1.78]);
});

const dates='| Shutdown date | Affected model | Status |\n| --- | --- | --- |\n'+
    '| **Jan 14, 2027** | \x60alpha\x60 | Deprecated |\n| **January 16, 2027** | \x60beta\x60 | Deprecated |';
test('model tables exclude feature labels and retain known dates after a malformed partial refresh',async t=>{
    const dir=await folder(t);
    const text=dates+'\n\n| Shutdown date | Affected feature or endpoint | Status |\n| Jan 11, 2027 | \x60priority\x60 | Deprecated |';
    assert.deepEqual(retirementTable(text),{alpha:'2027-01-14',beta:'2027-01-16'});
    await watchRecipes({recipes:[{id:'trial',model:'beta'}]},dir,now);
    const old=await platformRefresh(dir,null,null,now,async()=>text);
    const partial=await platformRefresh(dir,old,null,now+1,async()=>text.replace('January','Unrecognized'));
    const result=await modelWarnings(dir,partial,now+1);
    assert.deepEqual([result.fresh,result.rows[0].source,result.rows[0].date],[false,'last-known','2027-01-16']);
});

test('one cache snapshot enriches every itemized estimate without replacing caller observations',async t=>{
    const dir=await folder(t);
    await save(dir,'cache.json',{platform:{at:now,dates:retirementTable(dates)}});
    const plan={model:'beta',mode:'standard',expectedFinish:'2027-01-31T12:00:00Z',forecast:{inputTokens:2,outputTokens:1}};
    const explicit={...plan,modelObservation:{id:'beta',shutdown_date:'2027-05-01'}};
    const requests=[plan,{...plan,model:'alpha'},explicit,plan];
    const results=estimateWork(await withLifecycle({requests},dir,now)).items;
    assert.deepEqual(results.map(r=>r.modelLifecycle.shutdownDate),['2027-01-16','2027-01-14','2027-05-01','2027-01-16']);
    assert.deepEqual(results.map(r=>r.planningWarnings.includes('review-model-lifecycle')),[true,true,true,true]);
    assert.deepEqual(results.map(r=>r.modelLifecycle.overlapsShutdownDate),[true,true,false,true]);
    assert.deepEqual(results.map(r=>r.modelLifecycle.overlapsWarningDate),[true,true,true,true]);
    assert.deepEqual(results.map(r=>r.modelLifecycle.retirementEvidence.observationConflict),[false,false,true,false]);
    const early={...plan,expectedFinish:'2027-01-15T00:00:00Z'};
    const control=estimateWork(await withLifecycle(early,dir,now));
    assert.equal(control.modelLifecycle.overlapsWarningDate,false);
    assert.ok(!control.planningWarnings.includes('review-model-lifecycle'));
    assert.equal(plan.modelObservation,undefined);
    assert.equal((await withLifecycle({requests},dir,now+2*day)).requests[0].modelObservation,undefined);
});

test('standalone stale platform or funding cache schedules refresh and local withdrawal hides the old offer immediately',async t=>{
    const dir=await folder(t),ctx={stateDir:dir,root:dir,local:'1.0.0',managed:null,ownership:'git'};
    const at=Date.now()-4000,clock={at,checked:at};
    const set=(version,tools)=>save(dir,'funding-tools.json',{version,tools,observedAt:new Date(at).toISOString()});
    const {version,surface,...hostReader}=reader;
    await set('v1',[hostReader]);
    const funding=await scanFunding(dir,null,at,async()=>'');
    const cache={release:{...clock,value:{version:'1.0.0',tag:'v1.0.0',id:1,immutable:true,manifestSha256:null,
        url:'https://github.com/Draciste/Legatus/releases/tag/v1.0.0'}},dependencies:{...clock,value:[]},
        platform:{...clock,funding,dates:{}}};
    assert.equal(needsRefresh(cache,at),false);
    for(const platform of [undefined,{...cache.platform,checked:at-day},{...cache.platform,funding:{...funding,checked:at-day}}])
        assert.equal(needsRefresh({...cache,platform},at),true);
    await save(dir,'cache.json',cache);
    const old=(await status(ctx)).fundingDiscovery;
    assert.deepEqual([old.versions.connector,old.candidates.length],['v1',1]);
    const before=await readFile(join(dir,'cache.json'));
    await set('v2',[]);
    const current=(await status(ctx)).fundingDiscovery;
    assert.deepEqual([current.versions.connector,current.candidates.length],['v2',0]);
    assert.deepEqual(await readFile(join(dir,'cache.json')),before);
    const calls=[];
    // On the minimum Node 22 release fetch is a lazy accessor. Restore the
    // descriptor as well as the callable after the offline transport test.
    const original=Object.getOwnPropertyDescriptor(globalThis,'fetch');
    assert.equal(original.configurable,true);
    t.after(()=>Object.defineProperty(globalThis,'fetch',original));
    Object.defineProperty(globalThis,'fetch',{configurable:true,writable:true,value:async url=>{
        calls.push(String(url));
        return new Response(String(url).endsWith('deprecations.md')?dates:'');
    }});
    const local=await refresh(ctx,{now:at});
    assert.deepEqual([local.platform.funding.versions.connector,local.platform.funding.candidates.length,calls.length],['v2',0,0]);
    local.platform.funding.checked=at-day;
    await save(dir,'cache.json',local);
    const rebuilt=await refresh(ctx,{now:at});
    const api='https://developers.openai.com/api/';
    const operational=calls.filter(x=>x===api+'reference/llms.txt'||x===api+'docs/deprecations.md');
    assert.deepEqual(operational,[api+'reference/llms.txt',api+'docs/deprecations.md']);
    assert.deepEqual(calls.slice().sort(),[...operational,api+'docs/pricing.md',api+'docs/guides/rate-limits.md',
        api+'docs/guides/fast-mode.md',api+'docs/guides/ultrafast-mode.md',
        'https://api.github.com/repos/openai/openai-openapi/commits?path=openapi.json&per_page=1',
        'https://data.iana.org/time-zones/tzdb/version',
        'https://help.openai.com/en/articles/10306912-sharing-feedback-evaluation-and-fine-tuning-data-and-api-inputs-and-outputs-with-openai'].sort());
    assert.deepEqual(Object.values(rebuilt.platform.sources).map(row=>row.error),Array(7).fill('source-unavailable'));
    assert.equal(rebuilt.platform.funding.checked,at);
    assert.equal(rebuilt.platform.dates.beta,'2027-01-16');
    assert.equal(needsRefresh(rebuilt,at),false);
});

test('Batch rejects nested summaries and ambiguous flags before applying long context rates',()=>{
    const pricing={model,mode:'batch',source:'fixture',currency:'USD',checkedAt,
        perMillion:{input:1,cachedInput:0.05,output:5},longPerMillion:{input:2,cachedInput:0.1,output:7.5}};
    const row=flags=>({model,pricing,mode:'batch',forecast:{inputTokens:300000,outputTokens:10000,...flags}});
    for(const flags of [{singleRequest:false},{single_request:false},{singleRequest:'true'},{multiStep:0},{multi_step:true}]){
        assert.throws(()=>estimateWork({requests:[row(flags)]}),/single-request/);
    }
    const half=row({inputTokens:150000,outputTokens:5000});
    assert.equal(estimateWork({requests:[row({single_request:true})]}).estimatedTokenCost,0.675);
    assert.equal(estimateWork({requests:[half,half]}).estimatedTokenCost,0.35);
});

test('cache comparison binds effective parent, key, TTL and price tier across the entire trial',()=>{
    for(const mode of ['static-tools','configuration-update']){
        const evidence=pair(mode);
        for(const r of evidence.runs)for(const obj of [r.request,r.response]){
            Object.assign(obj,{previous_response_id:'resp_parent',prompt_cache_key:'key',prompt_cache_options:{ttl:'30m'}});
        }
        assert.ok(cacheComparison(evidence).pairs[0].estimatedCostDeltaUSD!=null);
        for(const field of ['previous_response_id','prompt_cache_key','prompt_cache_options']){
            const mismatch=structuredClone(evidence);
            mismatch.runs[1].response[field]=field==='prompt_cache_options'?{ttl:'12h'}:'other';
            assert.throws(()=>cacheComparison(mismatch),/cache context/);
        }
        for(const r of evidence.runs){delete r.request.service_tier;r.response.service_tier='fast';}
        assert.equal(cacheComparison(evidence).pairs[0].estimatedCostDeltaUSD,null);
        evidence.prices.service_tier='fast';
        assert.ok(cacheComparison(evidence).pairs[0].estimatedCostDeltaUSD!=null);
    }
});

test('the same token evidence in either order supports the same daily decision',()=>{
    const row={...grant,kind:'platform-balance',grantId:undefined,expiresAt:undefined};
    const group={...row,kind:'daily-sharing',unit:'tokens',scopeId:projectId,remaining:1800,modelGroup:'group-one'};
    const plan={unit:'tokens',estimatedAmount:1800,workload:'platform',scope:funds.scope,modelGroup:group.modelGroup,sharingEligible:true};
    for(const flag of [undefined,false]){
        const other={...row,available:flag};
        for(const observations of [[row,other,group],[group,other,row]]){
            assert.equal(fundingReview({...plan,observations},now).dailyCoverage.state,flag===false?'unknown':'estimated-fit');
        }
    }
});

test('Costs receipts cannot contradict the page tail or the opaque cursor',()=>{
    const startTime=0,endTime=86400;
    const usageQuery={startTime,endTime,bucketWidth:'1d',apiSource:'agents_api',projectIds:[projectId],
        groupedBy:['project_id','model_family','api_source','completion_window'],filters:{}};
    const receipt={action:'admin.usage.costs',credentialRoute:'openai-admin-api-key',httpStatus:200,usageQuery};
    const data={object:'page',has_more:false,data:[]};
    const testPage=pagination=>reviewCosts({organization,projectId,startTime,endTime,
        pages:[{organization,receipt:{...receipt,pagination},data}]});
    assert.equal(testPage({hasMore:false,state:'complete'}).paginationComplete,true);
    for(const p of [{hasMore:true},{nextPage:'different'},{state:'next-page-available'},null]){
        assert.throws(()=>testPage(p),/pagination/);
    }
});

test('short-lived observations cannot restore a superseded grant or balance when they become stale',()=>{
    const time=n=>new Date(now+n).toISOString();
    for(const kind of ['platform-grant','platform-balance']){
        const original={...grant,checkedAt:time(0),kind,...(kind==='platform-balance'?{grantId:undefined}:{})};
        const newer={...original,remaining:0,available:false,checkedAt:time(80),validUntil:time(110)};
        const decision=(rows,ts)=>fundingReview({workload:'platform',scope:{organization},unit:'USD',estimatedAmount:1,
            observations:rows},now+ts).observations.filter(r=>r.eligibleEstimateFits===true).map(r=>r.checkedAt);
        for(const row of [newer,...(kind==='platform-grant'?[{...newer,remaining:9,expiresAt:time(70)}]:[])]){
            for(const rows of [[row,original],[original,row]]){
                for(const offset of [80,109,110,111,500])assert.deepEqual(decision(rows,offset),[]);
                assert.deepEqual(decision([...rows,{...original,checkedAt:time(130)}],131),[time(130)]);
            }
            for(const extra of [{dataAsOf:time(-100)},{scopeId:'org_else'},{dataAsOf:time(100)},{evidence:'estimated'},
                {source:'forecast'},...(kind==='platform-grant'?[{grantId:'G2'}]:[])]){
                assert.deepEqual(decision([original,{...row,...extra}],111),[time(0)]);
            }
        }
        assert.deepEqual(decision([original,newer],79),[time(0)]);
    }
});

test('one queued request is indivisible, even inside a priced list of individual requests',()=>{
    for(const mode of ['standard','batch']){
        const validUntil=new Date(Date.now()+300000).toISOString(),at=new Date(Date.now()-10000).toISOString();
        const capacity={organization,project:projectId,model,mode,sharedQueueInputTokens:50000,sharedQueueUsed:0,
            source:'direct',checkedAt:at,validUntil};
        const base={model,mode,capacity,scope:{organization,project:projectId},...(mode==='batch'?{}:
            {service_tier:'default',background:true,background_options:{completion_window:'8h'}})};
        for(const n of [49999,50000,50001,300000]){
            const forecast={inputTokens:n,outputTokens:20,queueScope:'partition',queuedInputTokens:1};
            const item={...base,forecast:{...forecast,singleRequest:true}};
            for(const p of [estimateWork(item),estimateWork({requests:[item]}).items[0]]){
                assert.equal(p.planValidation,'invalid-forecast');
                assert.ok(p.planningWarnings.includes('partition-smaller-than-request'));
                assert.equal(p.checks[2].need,n);
                assert.equal(p.checks[2].fitsEstimate,null);
            }
            assert.equal(estimateWork({...base,forecast:{...forecast,queuedInputTokens:n,singleRequest:true}}).checks[2].fitsEstimate,n<=50000);
            if(mode==='batch')assert.equal(estimateWork({...base,forecast}).checks[2].need,1);
        }
    }
});

test('a declared multi-request aggregate cannot silently use one long-context price or one TPM peak',()=>{
    const plan={model,mode:'standard',pricing:{model,mode:'standard',checkedAt,source:'fixture',currency:'USD',
        perMillion:{input:2,output:10},longPerMillion:{input:4,output:15}}};
    const item=(n,out=100,flags={})=>({...plan,forecast:{inputTokens:n,outputTokens:out,...flags}});
    assert.equal(estimateWork(item(300000)).estimatedTokenCost,1.2015);
    assert.equal(estimateWork({requests:[item(150000,50),item(150000,50)]}).estimatedTokenCost,0.601);
    for(const flags of [{singleRequest:false},{single_request:false},{singleRequest:false,multiStep:false}]){
        const aggregate=estimateWork(item(272001,100,flags));
        assert.equal(aggregate.estimatedTokenCost,null);
        assert.equal(aggregate.checks[0].need,null);
        assert.ok(aggregate.planningWarnings.includes('price-per-request-required'));
        assert.equal(estimateWork(item(272000,100,flags)).estimatedTokenCost,0.545);
    }
});

function costFixture(){
    const startTime=Date.UTC(2026,11,18)/1000,endTime=startTime+4*86400;
    const pages=[0,1,2,3].map(i=>{
        const start_time=startTime+86400*i;
        const row={object:'organization.costs.result',project_id:projectId,api_source:'agents_api',model_family:'newfamily',
            completion_window:'unlabeled',amount:{currency:'usd',value:i===2?-0.25:0.5}};
        return {organization,receipt:{action:'admin.usage.costs',credentialRoute:'openai-admin-api-key',httpStatus:200,
            usageQuery:{startTime,endTime,bucketWidth:'1d',apiSource:'agents_api',groupedBy:['project_id','model_family','api_source','completion_window'],
                filters:{},projectIds:[projectId],page:i?'page'+i:null}},
            data:{object:'page',has_more:i!==3,next_page:i!==3?'page'+(i+1):null,
                data:[{object:'bucket',start_time,end_time:start_time+86400,results:[row]}]}};
    });
    return {startTime,endTime,pages,organization,projectId};
}

test('Costs revalidates every supplied verification, method and page, including corrections and old receipts',()=>{
    for(let i=0;i<4;i++){
        for(const section of ['adminMetricVerification','usageWindowVerification']){
            for(const value of [null,{},[],{state:'verified',reason:'error'},{state:'mismatch'},{state:'unverified'},{state:'surprise'}]){
                const p=costFixture();p.pages[i].receipt[section]=value;
                assert.throws(()=>reviewCosts(p),/cost|page/i);
            }
        }
        for(const change of [{sourceMethod:'POST'},{sourceMethod:null},{pagination:{state:'mismatch'}}]){
            const p=costFixture(); Object.assign(p.pages[i].receipt,change);
            assert.throws(()=>reviewCosts(p));
        }
    }
    const p=costFixture();
    assert.equal(reviewCosts(p).amount,1.25);
    for(const page of p.pages)Object.assign(page.receipt,{sourceMethod:'GET',adminMetricVerification:{state:'verified'}});
    assert.equal(reviewCosts(p).amount,1.25);
    p.pages.reverse();
    assert.throws(()=>reviewCosts(p));
});

test('Costs attributes invalid groups to the original page instead of the terminal page',async()=>{
    for(let i=0;i<4;i++){
        for(const issue of ['missing','duplicate']){
            const plan=costFixture(),row=plan.pages[i].data.data[0].results;
            if(issue==='missing')delete row[0].completion_window;
            else row.push({...row[0]});
            let n=0;
            const client=await sdk(async()=>Response.json(plan.pages[n++].data,{headers:{'openai-organization':organization}}));
            await assert.rejects(collectCosts(plan,client),new RegExp('Cost page '+(i+1)+' incomplete'));
        }
    }
});

test('both cache comparisons check the identity returned in either spelling of conversation',()=>{
    for(const mode of ['configuration-update','static-tools']){
        for(const req of ['conv_own',{id:'conv_own'}]){
            const p=pair(mode);
            for(const run of p.runs)run.request.conversation=req;
            assert.equal(cacheComparison(p).pairs.length,1);
            for(const k of [0,1]){
                const result=p.runs[k].response;
                for(const good of ['conv_own',{id:'conv_own'}]){
                    result.conversation=good;
                    assert.equal(cacheComparison(p).pairs.length,1);
                }
                for(const bad of ['conv_other',{id:'conv_other'},null,{},['conv_own']]){
                    result.conversation=bad;
                    assert.throws(()=>cacheComparison(p));
                }
                delete result.conversation;
            }
        }
    }
});

test('model dates distinguish stale, future, conflicted and updated sources in warnings and scheduling',async t=>{
    const dir=await folder(t),now=Date.parse('2026-12-26T14:43:10Z');
    const recipe={id:'voice',model:'tts-1'},bundled='2027-01-06',later='2027-01-15';
    const item={model:recipe.model,mode:'standard',expectedFinish:'2027-01-06T01:00:00+01:00',forecast:{singleRequest:true,inputTokens:10,outputTokens:20}};
    const {announcement}=await import('../update/cli.mjs');
    await watchRecipes({recipes:[recipe]},dir,now);
    for(const [at,date,error,source,boundary] of [
        [now-day*10,later,'unavailable','bundled',bundled],[now+5,later,null,'bundled',bundled],
        [now-2*day,'2025-01-01',null,'bundled',bundled],[now,later,'unavailable','bundled',bundled],
        [now,later,null,'public',bundled],[now,'2027-01-03',null,'public','2027-01-03'],
        [now,bundled,null,'public',bundled],[now,undefined,null,'bundled',bundled]]){
        const platform={at,error,dates:date?{[item.model]:date}:{}};
        await save(dir,'cache.json',{platform});
        const watch=await modelWarnings(dir,platform,now),row=watch.rows[0];
        const enriched=await withLifecycle({requests:[item]},dir,now);
        assert.deepEqual(enriched.requests[0].modelObservation,source==='public'?{id:item.model,shutdown_date:date}:undefined);
        const planned=estimateWork(enriched).items[0];
        assert.equal(row.source,source);
        assert.equal(row.date,source==='public'?date:bundled);
        const decision=planned.modelLifecycle;
        assert.equal(decision.retirementEvidence.warningDate,boundary);
        assert.equal(decision.retirementEvidence.bundledDate,bundled);
        assert.equal(decision.retirementEvidence.publicDate,date??null);
        assert.equal(decision.retirementEvidence.conflict,!!date&&date!==bundled);
        assert.ok(planned.planningWarnings.includes('review-model-lifecycle'));
        const a=announcement({modelWatch:watch},[],true);
        assert.ok(a.includes(bundled));
        if(date!==undefined&&date!==bundled)assert.ok(a.includes(date));
    }
    const before={...item,expectedFinish:'2027-01-05T18:59:59-05:00'};
    assert.equal(estimateWork(before).modelLifecycle.overlapsShutdownDate,false);
    await save(dir,'cache.json',{platform:{at:now,dates:{[item.model]:bundled}}});
    const seen=async age=>await withLifecycle(item,dir,now+age);
    assert.deepEqual((await seen(2*day-1)).modelObservation,{id:item.model,shutdown_date:bundled});
    const expired=await seen(2*day);
    assert.equal(Object.hasOwn(expired,'modelObservation'),false);
    assert.equal(estimateWork(expired).modelLifecycle.retirementEvidence.source,'bundled');
    assert.equal((await withLifecycle({...item,modelObservation:null},dir,now)).modelObservation,null);
    const explicit={...item,modelObservation:{id:item.model,shutdown_date:null}};
    const check=estimateWork(await withLifecycle(explicit,dir,now));
    assert.equal(check.modelLifecycle.state,'no-date-announced');
    assert.ok(check.planningWarnings.includes('review-model-lifecycle'));
    const defer={id:'voice',code:'model',model:item.model,date:bundled,until:now+100};
    await watchRecipes({defer},dir,now);
    await watchRecipes({recipes:[]},dir,now);
    await watchRecipes({recipes:[recipe]},dir,now);
    const read=async n=>(await modelWarnings(dir,{},n)).rows[0].deferred;
    assert.equal(await read(now+1),true);
    assert.equal(await read(now+100),false);
});
