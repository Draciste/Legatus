import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {day} from '../update/core.mjs';
import {announcement} from '../update/cli.mjs';
import {refreshSources,refreshSources as refresh,sourceStatus,publicDue,publicNotices} from '../openai-source-watch.mjs';
import {priceSnapshot,priceChanges,termSnapshot,sourceEvidence,sha} from '../public-contract.mjs';
import {assessDailyRequest,reviewedTerms} from '../openai-funding-contract.mjs';
import {interfacePin} from '../openai-interface-check.mjs';
import {watchRecipes,modelWarnings,withLifecycle,platformRefresh,localRecipes} from '../openai-watch.mjs';
import {estimateWork} from '../openai-estimate.mjs';
import {zoneRevision} from '../zone-clock.mjs';

const stamp=Date.parse('2026-12-30T12:00:00Z');
const iso=n=>new Date(n).toISOString();
const example='# Pricing\n\nRegional processing surcharge 10%.\n### Standard pricing data\n\n'+
    '| Model | Input | Cached input | Output |\n|---|---|---|---|\n| gpt-a | $8 | $1 | $36 |\n\n'+
    '### Fast pricing data\n\n| Model | Input | Output |\n|---|---|---|\n| gpt-b | $2 | $10 |\n\n'+
    '### Tools\n\n| Tool | Details | Pricing |\n|---|---|---|\n| File search | Calls | $3 |\n';
const article='<article><p>OpenAI</p><p>Unrecognized terms for this offer. Confirm the entire request, account and scope before dispatch.</p></article>';
const model='gpt-6.1-sol';
async function temp(t){
    const dir=await mkdtemp(join(tmpdir(),'legatus-public-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    return dir;
}
const call=(model,at=stamp)=>{
    const scope={organization:'org_test',project:'proj_test'};
    return {request:{model,input:'hi',max_output_tokens:10},scope,sharing:{...scope,enabled:true,eligible:true,
        tier:'build',checkedAt:iso(at),validUntil:iso(at+day)},inputTokens:10};
};
const respond=(seen=[],overrides={})=>async(url,settings)=>{
    const address=new URL(url);
    seen.push(address);
    assert.equal(settings.credentials,'omit');
    assert.equal(settings.redirect,'error');
    assert.equal(settings.body,undefined);
    assert(!JSON.stringify(settings.headers).includes('Authorization'));
    if(address.host==='api.github.com')return Response.json([{sha:interfacePin().revision}]);
    if(address.host==='help.openai.com')return new Response(overrides.terms??article);
    if(address.host==='data.iana.org')return new Response(overrides.zone??zoneRevision);
    return new Response(overrides.price??example);
};

test('a lightweight revision probe, daily notices and weekly zone check stay distinct and make no account calls',async()=>{
    const seen=[];
    const first=await refreshSources(null,stamp,respond(seen));
    assert.equal(seen.length,7);
    assert.deepEqual([...new Set(seen.map(a=>a.host))].sort(),
        ['api.github.com','data.iana.org','developers.openai.com','help.openai.com']);
    assert.equal(first.specification.facts.scope,'revision-only');
    assert.equal(first.specification.facts.newBehaviorEnabled,false);
    assert.equal(first.specification.facts.compared,0);
    assert.equal(first.timezone.facts.state,'unchanged');
    assert(!publicDue(first,stamp+day-1));
    assert(publicDue(first,stamp+day));
    let state=first;
    for(let n=1;n<7;n++)state=await refresh(state,stamp+n*day,respond(seen));
    assert.equal(seen.filter(x=>x.host==='data.iana.org').length,1);
    state=await refresh(state,stamp+7*day,respond(seen,{zone:'2099z'}));
    assert.equal(seen.filter(x=>x.host==='data.iana.org').length,2);
    const status=sourceStatus(state,stamp+7*day);
    assert.equal(status.timezone.state,'review');
    assert.match(announcement({publicSources:status}),/timezone for automations.preview/);
    const latest=await refresh(state,stamp+7*day+1,respond([],{zone:'2100a'}),true);
    assert.notEqual(announcement({publicSources:status}),announcement({publicSources:sourceStatus(latest,stamp+7*day+1)}));
});

test('failed refresh keeps the exact last success, cannot extend it, and cannot hide earlier changes',async()=>{
    const first=await refreshSources(null,stamp,respond());
    const broken=await refresh(first,stamp+day,async()=>new Response('bogus',{status:206}));
    const status=sourceStatus(broken,stamp+day);
    for(const [name,row] of Object.entries(status)){
        if(name==='timezone')continue;
        assert.deepEqual([row.lastAttempt,row.lastSuccess,row.freshness],[stamp+day,stamp,'refresh-failed']);
        assert.deepEqual(row.observation,first[name].facts);
    }
    assert.equal(status.terms.reviewState,'changed');
    const invalid=structuredClone(broken);
    invalid.terms.facts.state='unchanged';
    assert.equal(sourceStatus(invalid,stamp+day).terms.lastSuccess,null);
    assert(publicDue(invalid,stamp+day));
    assert.equal(sourceStatus(first,stamp-1).terms.freshness,'invalid-clock');
    assert.equal(sourceStatus(first,stamp+2*day).pricing.freshness,'stale');
    assert.equal(sourceStatus(first,stamp+2*day).timezone.freshness,'fresh');
});

test('daily terms check the exact group, caps, exclusions, reset and whole-request risk independently',async()=>{
    const policy=reviewedTerms();
    const paragraph=s=>'<p>'+s+'</p>';
    const html='<article>OpenAI Updated: 7 days ago '+[
        '1M token group for Launch and Grow (250K for Build):',...policy.groups.first,
        '10M token group for Launch and Grow (2.5M for Build):',...policy.groups.second,
        '250,000 tokens for the first group and 2.5 million for the second',
        '1 million tokens for the first group and 10 million for the second',
        'Fine-tuned models, fine-tuning training, evals, and tool use are not included.',
        'positive account balance','only usage on those projects would qualify',
        'that entire request is billed at normal rates.','resets at 00:00 UTC each day.'
    ].map(paragraph).join('')+'</article>';
    const base=termSnapshot(html,policy);
    assert(Object.values(base.checks).every(Boolean));
    assert.deepEqual(termSnapshot(html.replace('7 days','8 days'),policy),base);
    for(const [word,name]of [[model,'groups'],['250,000','ceilings'],['evals','exclusions'],['positive','balance'],
        ['those projects','scope'],['entire request','wholeRequest'],['00:00','reset']]){
        const edited=termSnapshot(html.replace(word,'other'),policy);
        assert.equal(edited.checks[name],false);
        assert.notEqual(edited.textSha256,base.textSha256);
    }
    assert.throws(()=>termSnapshot(html+html,policy));
    // A plausible article with all keywords, a caller assertion or a stale digest is insufficient.
    const sources=sourceStatus(await refresh(null,stamp,respond([],{terms:html})),stamp);
    assert.equal(sources.terms.state,'review');
    const input=call(model);
    assert(assessDailyRequest({...input,publicSources:sources},stamp).qualified);
    const actual=assessDailyRequest({...input,[sourceEvidence]:sources},stamp);
    assert.deepEqual(actual.issues,['public-terms-changed']);
    assert(!actual.qualified);
    const until=Date.parse(policy.checked)+30*day;
    assert.equal(sourceStatus(null,until-7*day-1).terms.reviewState,'bundled');
    assert.equal(sourceStatus(null,until-7*day).terms.reviewState,'due-soon');
    assert(publicNotices(sourceStatus(null,until)).some(x=>x.includes('expired')));
    assert(assessDailyRequest(call(model,until-1),until-1).qualified);
    assert(!assessDailyRequest(call(model,until),until).qualified);
});

test('pricing deltas identify model, mode, tool, field and regional changes without inferring a price',async()=>{
    const base=priceSnapshot(example);
    for(const [from,mode,name,field]of [['$1 | $36','standard','gpt-a','cached-input'],
        ['$8','standard','gpt-a','input'],['$10','fast','gpt-b','output'],['$3 |','other','file-search','pricing']]){
        const edited=example.replace(from,from.replace('$','$0'));
        const delta=priceChanges(base,edited);
        assert.equal(delta.broad,false);
        assert.equal(delta.changes.length,1);
        assert.deepEqual([delta.changes[0].name,delta.changes[0].mode,delta.changes[0].fields],[name,mode,[field]]);
    }
    const area=priceChanges(base,example.replace('10%','12%'));
    assert(area.broad&&area.dimensions.includes('regional'));
    for(const edited of [example.replace('Cached input','Cache read'),example.replace('gpt-a','gpt-c'),
        example.replace('$8 |',''),example.replace('Input','Output')])assert(priceChanges(base,edited).broad);
    const pins=JSON.parse(await readFile(new URL('../public-pins.json',import.meta.url)));
    assert.equal(pins.pricingSha256,interfacePin().documents.pricing.sha256);
    assert.equal(pins.prices.tables.length,21);
    assert.equal(pins.prices.tables.reduce((n,x)=>n+Object.keys(x.rows).length,0),220);
    assert.equal(sha(await readFile(new URL('../public-pins.json',import.meta.url))),'b2f4b06e9133dfe267af600d713cb6f42e34e63169876a9c8b6d79aa4ee7f63c');
});

test('model, region and endpoint use different clocks and the earlier risk follows the consumer',async t=>{
    const dir=await temp(t);
    const recipes=[{id:'eu',model:'gpt-5.4-mini',region:'Europe',service_tier:'priority'},
        {id:'away',model:'gpt-5.4-mini',region:'US',service_tier:'fast'},
        {id:'normal',model:'gpt-5.4-mini',region:'EU',service_tier:'default'},
        {id:'voice',model:'beta',endpoint:'https://api.openai.com/v1/audio/translations/'},
        {id:'safe',model:'beta',endpoint:'/v1/audio/transcriptions'}];
    const published='| Shutdown date | Affected model | Status |\n| Jan 14, 2027 | `alpha` | Deprecated |\n\n'+
        '| Shutdown date | Affected feature or endpoint | Status |\n'+
        '| Jan 3, 2027 | GPT-5.2, GPT-5.4, and GPT-5.4 mini with EU data residency and `service_tier: fast` or `priority` | Deprecated |\n'+
        '| Feb 5, 2027 | `/v1/audio/translations` | Deprecated |';
    const platform=await platformRefresh(dir,null,null,stamp,async()=>published);
    assert.equal(platform.error,undefined);
    const cache=join(dir,'cache.json');
    await writeFile(cache,JSON.stringify({platform}));
    await watchRecipes({recipes},dir,stamp);
    const report=await modelWarnings(dir,platform,stamp+1);
    assert.equal(report.calendar.review,true);
    const scoped=r=>r.notices.filter(x=>x.scope).map(x=>[x.code,x.date]);
    assert.deepEqual(report.rows.map(scoped),[[['eu-fast','2027-01-03']],[],[],[['endpoint','2027-02-05']],[]]);
    assert(report.rows[0].notices.find(x=>x.scope).conflict);
    assert.equal(report.rows[3].notices.find(x=>x.scope).source,'public');
    const plans=recipes.map(r=>({...r,mode:r.service_tier==='default'?'standard':'fast',
        expectedFinish:'2027-02-06T00:00:00Z',forecast:{singleRequest:true,input_tokens:8,output_tokens:1}}));
    const {items}=estimateWork(await withLifecycle({requests:plans},dir,stamp));
    assert.equal(items[0].routing.euFastEnd,'2027-01-03');
    assert.equal(items[1].routing.euFastEnd,undefined);
    assert.equal(items[2].routing.euFastEnd,undefined);
    assert(items[3].planningWarnings.includes('endpoint-retired'));
    assert(!items[4].planningWarnings.includes('endpoint-retired'));
    const offline=await platformRefresh(dir,platform,null,stamp+2,async()=>{throw Error();});
    assert.equal((await modelWarnings(dir,offline,stamp+3)).calendar.freshness,'refresh-failed');
    const dropped=await platformRefresh(dir,platform,null,stamp+4,async()=>published.split('\n\n')[0]);
    const stale=await modelWarnings(dir,dropped,stamp+4);
    assert(stale.rows[0].notices.some(n=>n.omitted&&n.warningDate==='2027-01-03'));
    assert(!stale.fresh);
    const unknown=await platformRefresh(dir,platform,null,stamp+5,async()=>published.replace('EU data residency','CA data residency'));
    assert((await modelWarnings(dir,unknown,stamp+5)).calendar.review);
    const historical=await localRecipes({recipes,asOf:iso(stamp-day)},dir);
    assert.equal(historical.recipes[0].issues.find(n=>n.code==='eu-fast').date,'2027-01-11');
});

test('A context note cannot hide the affected model or a dated variant from a pricing change',()=>{
    for(const label of ['gpt-5.4','gpt-5.4-pro','gpt-5.5','gpt-5.5-pro']){
        const original=example.replace('gpt-a',label+' (<272K context length)');
        const impact=priceChanges(priceSnapshot(original),original.replace('$8','$9'));
        assert.equal(impact.changes[0].name,label);
        const plan=name=>estimateWork({model:name,mode:'standard',service_tier:'default',forecast:{inputTokens:9,outputTokens:20},
            [sourceEvidence]:{pricing:{state:'review',observation:{impact}}}});
        assert.ok(plan(label).referenceWarnings.includes('review-public-pricing'));
        assert.ok(plan(label+'-2026-01-02').referenceWarnings.includes('review-public-pricing'));
        assert(!plan('gpt-6.2-astra').referenceWarnings);
    }
});

test('The Whisper rate reaches whisper-1 without catching realtime transcriptions or accepting unknown display labels',()=>{
    const original=example.replace('gpt-a','Whisper');
    const changed=priceChanges(priceSnapshot(original),original.replace('$8','$6'));
    assert.equal(changed.changes[0].name,'whisper-1');
    assert.equal(priceSnapshot(original.replace('Whisper','Unknown Label')),null);
    const plan=model=>estimateWork({model,mode:'standard',service_tier:'default',forecast:{inputTokens:9,outputTokens:20},
        [sourceEvidence]:{pricing:{state:'review',observation:{impact:changed}}}});
    assert.ok(plan('whisper-1').referenceWarnings.includes('review-public-pricing'));
    assert(!plan('gpt-realtime-whisper').referenceWarnings);
});

import {spawnSync as runCli} from 'node:child_process';
import {fileURLToPath as fromUrl,pathToFileURL as asUrl} from 'node:url';

// Use the actual entry module. Importing update/cli first can hide a circular
// wait when a new upstream revision triggers inspection of the local routes.
test('Direct update finishes a changed specification, keeps media evidence and releases its lock',async t=>{
    const dir=await temp(t),hook=join(dir,'changed-source.mjs');
    const entry=fromUrl(new URL('../openai-agents.mjs',import.meta.url));
    const fixture=async()=>{
        const {default:fs}=await import('node:fs');
        const {syncBuiltinESMExports}=await import('node:module');
        const {createHash}=await import('node:crypto');
        const read=fs.readFileSync;
        let oldBytes,newBytes,base;
        const revision='b'.repeat(40);
        fs.readFileSync=function(file,...args){
            const raw=read.call(this,file,...args);
            if(!(file instanceof URL)||!file.pathname.endsWith('/provider-index.json'))return raw;
            const pin=JSON.parse(raw);
            const spec={openapi:'3.1.0',info:{title:'OpenAI API',version:'1'},
                paths:{},components:{schemas:{Local:{type:'string'}}}};
            for(const [method,path,operationId] of Object.values(pin.routes))
                (spec.paths[path]??={})[method.toLowerCase()]={operationId,responses:{200:{description:'ok'}}};
            pin.operations=Object.values(spec.paths).reduce((sum,p)=>sum+Object.keys(p).length,0);
            base=pin.revision;
            oldBytes=JSON.stringify(spec);
            const [method,path]=pin.routes['responses.create'];
            delete spec.paths[path][method.toLowerCase()];
            if(Object.keys(spec.paths[path]).length===0)delete spec.paths[path];
            newBytes=JSON.stringify(spec);
            pin.sha256=createHash('sha256').update(oldBytes).digest('hex');
            return Buffer.from(JSON.stringify(pin));
        };
        syncBuiltinESMExports();
        globalThis.fetch=async input=>{
            const url=new URL(input);
            if(url.hostname==='api.github.com'&&url.pathname.endsWith('/openai-openapi/commits'))
                return Response.json([{sha:revision}]);
            if(url.hostname==='raw.githubusercontent.com'&&url.pathname.endsWith('/openapi.json'))
                return new Response(url.pathname.includes('/'+base+'/')?oldBytes:newBytes);
            return new Response('',{status:503});
        };
    };
    await writeFile(hook,'await ('+fixture.toString()+')();\n',{flag:'wx'});
    const env={PATH:dir,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,APPDATA:dir,LEGATUS_UPDATE_DIR:dir,
        LEGATUS_UPDATE_MODE:'manual',DRACISTE_MEDIA_HOME:join(dir,'absent')};
    for(const k of ['SystemRoot','WINDIR','TMP','TEMP','TMPDIR','LANG','COMSPEC','PATHEXT'])
        if(process.env[k])env[k]=process.env[k];
    const cli=(...args)=>runCli(process.execPath,['--import',asUrl(hook).href,entry,'update',...args],{
        encoding:'utf8',timeout:45000,windowsHide:true,maxBuffer:4*1024*1024,env});
    const result=cli('check','--only','dependencies','--fresh');
    // 503 from the unrelated registries stays visible. Never accept a silent exit.
    assert.equal(result.status,1,result.stderr.slice(0,600));
    const status=cli('status');
    assert.equal(status.status,0,status.stderr.slice(0,600));
    for(const raw of [result.stdout,status.stdout]){
        const row=JSON.parse(raw),observed=row.publicSources.specification.observation;
        assert.equal(observed.revision,'b'.repeat(40));
        assert.equal(observed.routeChecks.state,'operation-mismatch');
        assert.ok(observed.routeChecks.broken.includes('responses.create'));
        assert.equal(observed.newBehaviorEnabled,false);
        assert.equal(row.dependencies.find(v=>v.name==='mediabunny').required,true);
        assert.equal(row.dependencies.find(v=>v.name==='@ffmpeg/core').installed,null);
    }
    const second=cli('check','--only','dependencies','--fresh');
    assert.equal(second.status,1);
    assert.ok(JSON.parse(second.stdout).dependenciesError);
});
