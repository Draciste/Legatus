import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildClient,runInvocation} from '../openai-agents.mjs';
import {recover} from '../openai-recovery.mjs';
import {cacheComparison} from '../openai-paired.mjs';

const model='gpt-6.2-sol',project='proj_example',baseline='resp_prior',id='resp_today';
const input=[{role:'user',content:'Žlutá'}],expected='Žlutá';
const output=[{type:'message',role:'assistant',id:'msg_words',status:'completed',content:[{type:'output_text',text:expected,annotations:[]}]}];
const diagnostic={type:'cache_miss',reason:'input_changed',cache_missed_tokens:2,comparison_reusable_tokens:27};
const value={id,model,output,created_at:12,completed_at:13,object:'response',service_tier:'default',status:'completed',
    prompt_cache_options:{comparison_response_id:baseline},prompt_cache_diagnostics:diagnostic,
    usage:{input_tokens:142,output_tokens:1,total_tokens:143,input_tokens_details:{cached_tokens:96,cache_write_tokens:0}}};
const runtime=fileURLToPath(new URL('../agents-sdk',import.meta.url));
test('cache comparison integrity at creation and retrieval keeps the answer, baseline and accounting distinct',async()=>{
    let reply,seen=[];
    const client=await buildClient('test-only',runtime,async(url,init)=>{
        seen.push([url,init.body]);return Response.json(reply);
    });
    const good={type:'cache_hit'},cases=[
        [diagnostic,true],[good,true],[{type:'comparison_response_not_found'},true],[{type:'unavailable'},true],
        [{...diagnostic,reason:null}],[{...diagnostic,reason:'future'}],[{...diagnostic,reason:['tools_changed']}],
        [{...diagnostic,cache_missed_tokens:28}],[{...diagnostic,cache_missed_tokens:undefined}],
        [{...diagnostic,cache_missed_tokens:'1'}],[{...diagnostic,comparison_reusable_tokens:-1}],
        [{type:'other'}],[undefined],[good,false,'resp_other'],[good,false,[]],[good,false,''],[good,false,null]
    ];
    try{
        for(const [d,valid=false,alt=baseline] of cases){
            reply={...value,prompt_cache_diagnostics:d,prompt_cache_options:{comparison_response_id:alt}};
            for(const plan of [{action:'responses.create',request:{model,input,prompt_cache_options:value.prompt_cache_options}},
                {action:'responses.retrieve',id,expectedCacheBaseline:baseline}]){
                const out=[];seen=[];process.exitCode=0;
                await runInvocation(client,plan,x=>out.push(x));
                assert.equal(seen.length,1);
                if(plan.id)assert.ok(!JSON.stringify(seen).includes(baseline));
                const {receipt:r,data}=out.at(-1),c=r.promptCache;
                assert.deepEqual(data.output,output);
                assert.equal(process.exitCode,valid?0:1);
                assert.equal(c.comparison.state,valid?'complete':'review');
                assert.equal(c.cachedInputTokens,96);
                assert.equal(c.savingsUSD,null);
                assert.equal(c.comparisonResponseId,baseline);
                assert.equal(r.nextStep,valid?'inspect-output':'review');
            }
        }
        seen=[];
        await runInvocation(client,{action:'responses.create',request:{model,input,freeOnly:true}},()=>{});
        assert.equal(seen.length,0);
    }finally{process.exitCode=0;}
});

test('restart recovery records a substituted baseline without overwriting the answer or trusting cache identity',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'legatus-restart-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const plan={project,resourceId:id,expectedCacheBaseline:baseline};
    const run=alt=>recover(plan,{responses:{retrieve:()=>({asResponse:async()=>Response.json({...value,prompt_cache_options:{comparison_response_id:alt}})})}},dir);
    const a=await run(baseline),b=await run('resp_other');
    assert.equal(a.promptCache.baseline.state,'matched');
    assert.equal(b.promptCache.baseline.state,'mismatch');
    assert.equal(b.next,'review-cache-evidence');
    assert.notEqual(a.cacheObservationKey,b.cacheObservationKey);
    assert.equal(a.handoff.digest,b.handoff.digest);
    assert.equal(b.handoff.first,false);
    assert.deepEqual(JSON.parse(await readFile(join(dir,b.handoff.key+'.json'))).result,output);
    const receipt=JSON.parse(await readFile(join(dir,b.cacheObservationKey+'.json')));
    assert.equal(receipt.promptCache.reportedComparisonResponseId,'resp_other');
});

test('cache pair accounts for prior writes and a bounded Health window without attributing observed savings to a prefix',()=>{
    const prices={model,mode:'standard',currency:'USD',perMillion:{input:2,cachedInput:0.1,cacheWrite30m:2.5}};
    const prior={model,output,object:'response',status:'completed',service_tier:'default',id:baseline,created_at:10,completed_at:11,
        usage:{...value.usage,input_tokens_details:{cached_tokens:0,cache_write_tokens:100,cache_write_tokens_details:{ttl_30m_tokens:100,ttl_12h_tokens:0}}}};
    const request={model,input},tools=[{type:'function',name:'sum'}];
    const change={type:'additional_tools',role:'developer',tools};
    const runs=[{project,expectedId:baseline,request,response:prior,prices},
        {project,expectedId:id,request:{...request,input:[...input,change]},response:value,prices}];
    assert.equal(cacheComparison({runs,expected,mode:'additional-tools'}).pairs[0].cachedDelta,96);
    assert.throws(()=>cacheComparison({runs,expected,mode:'configuration-update'}));
    const alert={id:'alert_A',object:'health.alert',alert_rule_id:'rule_X',occurred_at:14,created_at:15,type:'triggered',
        window:{started_at:12,ended_at:14},dimensions:{model,project_id:project,service_tier:'default'},
        measurement:{type:'prompt_cache_hit_rate',value:0.5,threshold:0.6,input_token_count:192,cached_input_token_count:96}};
    runs[1].request.prompt_cache_options={...value.prompt_cache_options};
    const p={project,runs,alert,mode:'observed-traffic'};
    const a=cacheComparison(p);
    assert.deepEqual(a.issues,[]);
    assert.equal(a.comparedWithOrdinaryInputUSD,0.0001324);
    assert.equal(a.toolsChanged,true);
    assert.deepEqual(a.correlation.ids,[id]);
    assert.equal(a.causationEstablished,false);
    for(const bad of [{...alert,dimensions:{...alert.dimensions,project_id:'other'}},{...alert,measurement:{...alert.measurement,value:0.9}}])
        assert.equal(cacheComparison({...p,alert:bad}).correlation.state,'unverified');
    assert.equal(cacheComparison({...p,alert:{...alert,window:{started_at:9,ended_at:13}}}).correlation.state,'outside-window');
    const changed=structuredClone(p);
    delete changed.runs[0].prices.perMillion.cacheWrite30m;
    assert.equal(cacheComparison(changed).comparedWithOrdinaryInputUSD,null);
    const swapped=structuredClone(p);
    swapped.runs[1].response.prompt_cache_options.comparison_response_id='resp_unrelated';
    assert.equal(cacheComparison(swapped).comparedWithOrdinaryInputUSD,null);
});
