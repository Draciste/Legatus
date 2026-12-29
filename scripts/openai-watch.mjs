// Public notices only. Never include a user's model, recipe, or account in a request.
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import path from 'node:path';
import {metadataBytes, json, atomic, context, lock, day} from './update/core.mjs';
import {readBalanceSchema} from './openai-funding-contract.mjs';
import {balanceCapabilities} from './openai-funding.mjs';
import {sourceEvidence,sha} from './public-contract.mjs';
import {sourceStatus} from './openai-source-watch.mjs';
import {endpointInfo,normalizedRegion,routeAssessment,euFastDeadline} from './openai-routing.mjs';
import {reviewRecipes,bundledShutdown,retirementSnapshot,retirementBase,familyRisk} from './openai-review.mjs';
import {exactZonedTime} from './openai-json.mjs';

const valid=s=>typeof s==='string' && /^[a-zA-Z0-9][\w.-]{0,126}$/.test(s);
const iso=d=>typeof d==='string' && /^\d{4}-\d\d-\d\d$/.test(d) && exactZonedTime(d+'T00:00:00Z')!=null;
const current=(at,now,ttl=day)=>Number.isSafeInteger(at)&&at<=now&&now-at<ttl;
const months='January February March April May June July August September October November December'.split(' ');
const noticeFile='model-watch.json';
export const noticesOrigin='https://developers.openai.com/api/docs/deprecations.md';
function publishedDate(label){
    const match=/^([A-Za-z]+) (\d{1,2}), (\d{4})$/.exec(label?.replace(/\*/g,''));
    if(!match)throw Error('Missing public date.');
    const month=months.findIndex(m=>m===match[1]||m.slice(0,3)===match[1])+1;
    const date=[match[3],String(month).padStart(2,'0'),match[2].padStart(2,'0')].join('-');
    if(!iso(date))throw Error('Invalid public date.');
    return date;
}
function scopedTable(text){
    const rows=Object.create(null),unknown=[];
    let active=false;
    for(const raw of text.split(/\r?\n/)){
        const line=raw.trim();
        if(!line.startsWith('|')){active=false;continue;}
        const [,label,item,status]=line.split('|').map(s=>s.trim());
        if(/^shutdown date$/i.test(label)){active=/^affected feature or endpoint$/i.test(item);continue;}
        if(!active||/^:?-+:?$/.test(label))continue;
        if(!/^(?:deprecated|shutdown)$/i.test(status?.replace(/\*/g,''))){unknown.push(sha(line));continue;}
        const date=publishedDate(label);
        const key=/^GPT-5\.2, GPT-5\.4, and GPT-5\.4 mini with EU data residency and \x60service_tier: fast\x60 or \x60priority\x60$/i.test(item)?'eu-fast':
            /^\x60\/v1\/[A-Za-z0-9._/-]+\x60$/.test(item)&&endpointInfo(item.slice(1,-1)).path===item.slice(1,-1)?
                item.slice(1,-1):null;
        if(!key){unknown.push(sha(line));continue;}
        if(rows[key]&&rows[key]!==date)throw Error('Ambiguous feature date.');
        rows[key]=date;
    }
    return {rows,unknown};
}
function readRetirements(text) {
    const withdrawals=new Map();
    const dates=new Map();
    let models=null;
    for(const line of text.split(/\r?\n/)){
        if(!line.trim().startsWith('|')){models=null;continue;}
        const fields=line.split('|').map(f=>f.trim());
        if(/^shutdown date$/i.test(fields[1])){
            models=/^affected models?$/i.test(fields[2]);
            continue;
        }
        if(models===false||/^:?-+:?$/.test(fields[1]))continue;
        const status=/^(deprecated|shutdown)$/i.test(fields[3]?.replace(/\*/g,''));
        const ids=fields[2]?.replace(/<a id="[^"]+"><\/a>/g,'').trim();
        const modelList=/^\x60[\w.-]+\x60(?:\s*,\s*\x60[\w.-]+\x60)*$/.test(ids);
        // Headerless excerpts are useful for offline checks. Never interpret
        // an inline label in a feature/endpoint description as a model.
        if(models===null&&(!modelList||!status))continue;
        if(models===true && modelList && /^withdrawn$/i.test(fields[3]?.replace(/\*/g,'')) &&
            /^(?:[-—]|withdrawn)$/i.test(fields[1])){
            for(const [,model] of ids.matchAll(/\x60([^\x60]+)\x60/g)){
                if(!valid(model)||dates.has(model))throw Error('Ambiguous withdrawal.');
                withdrawals.set(model,true);
            }
            continue;
        }
        if(!modelList||!status)throw Error('Incomplete model retirement row.');
        const date=publishedDate(fields[1]);
        for(const [,model] of ids.matchAll(/\x60([^\x60]+)\x60/g)){
            if(!valid(model))throw Error('Invalid model identifier.');
            if(withdrawals.has(model)||dates.has(model)&&dates.get(model)!==date)throw Error('Ambiguous public date.');
            dates.set(model,date);
        }
    }
    if(!dates.size&&!withdrawals.size) throw Error('No model rows recognized.');
    return {dates:Object.fromEntries(dates),withdrawn:Object.fromEntries(withdrawals)};
}
export function retirementTable(text){
    return readRetirements(text).dates;
}

async function publicText(name) {
    const response=await fetch('https://developers.openai.com/api/'+name,{
        signal:AbortSignal.timeout(9000),redirect:'error',credentials:'omit'});
    if(response.status!==200||response.headers.has('content-range')){
        await response.body?.cancel().catch(()=>{});
        throw Error('Source unavailable.');
    }
    let size=0;
    const chunks=[];
    for await(const chunk of response.body) {
        size+=chunk.length;
        if(size>4*1024*1024)throw Error('Public metadata exceeded limit.');
        chunks.push(chunk);
    }
    return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
}

export async function watchRecipes({recipes,defer},dir,now=Date.now()) {
    dir??=(await context()).stateDir;
    if(!recipes && !defer)throw Error('Provide recipes or defer an exact model date.');
    return lock(dir,async()=>{
        const file=path.join(dir,noticeFile);
        const old=await json(file,{recipes:[],defer:{}});
        if(recipes){
            if(!Array.isArray(recipes)||recipes.length>512)throw Error('Expected up to 512 recipes.');
            if(recipes.length)reviewRecipes({recipes});
            if(recipes.some(x=>!valid(retirementBase(x.model))||!valid(x.id)))throw Error('Use plain, bounded watch identifiers.');
            old.recipes=recipes.filter(x=>!['historical','example','migration-test'].includes(x.scope)).map(recipe=>{
                const {id,model,region,service_tier,projectTier,endpoint,scope}=recipe;
                if([service_tier,projectTier].some(s=>s!=null&&!valid(s))||
                    region!=null && (region.length>128||!normalizedRegion(region)&&!valid(region))||
                    endpoint!=null && (endpoint.length>196||endpointInfo(endpoint).issue))throw Error('Use plain tier, region and endpoint names without parameters.');
                return {id,model,region,service_tier,projectTier,endpoint,scope,
                    ...(recipe.tools?{tools:recipe.tools.map(({type})=>({type}))}:{})};
            });
            old.version=2;
        }
        if(defer){
            if(!valid(retirementBase(defer.model))||!iso(defer.date)||!Number.isSafeInteger(defer.until)||defer.until<=now||
                !old.recipes.some(x=>x.model===defer.model))throw Error('Use a watched model, exact date and future Unix milliseconds.');
            if(defer.code!=null||defer.id!=null){
                const recipe=old.recipes.find(x=>x.model===defer.model&&x.id===defer.id);
                if(!recipe||!valid(defer.code))throw Error('Use a watched recipe ID and issue code.');
                const key=noticeKey(recipe,defer.code,defer.date);
                const nowActive=Object.entries(old.delays??{}).filter(([,until])=>until>now);
                old.delays={...Object.fromEntries(nowActive),[key]:defer.until};
                if(Object.keys(old.delays).length>2048)throw Error('Too many deferred notices.');
            }else old.defer={...old.defer,[defer.model]:{date:defer.date,until:defer.until}};
        }
        await atomic(file,old);
        return {watched:old.recipes,changedModels:false};
    });
}

const noticeKey=(r,code,date)=>JSON.stringify([r.id,r.model,r.endpoint,r.service_tier,r.projectTier,r.region,code,date,...(r.tools?[r.tools]:[])]);
// Keep the newest usable observation distinct from a conservative planning
// date. A failed refresh or future clock cannot erase a bundled warning.
const retirementSource=Symbol('Legatus retirement source');
function datesFor(model,cache,now){
    const bundledDate=bundledShutdown(model);
    const base=retirementBase(model);
    const id=Object.hasOwn(cache?.dates??{},model)?model:base;
    const missing=Object.hasOwn(cache?.omitted??{},id)?cache.omitted[id]:null;
    const observed=Object.hasOwn(cache?.dates??{},id)?cache.dates[id]:missing?.date;
    const withdrawn=cache?.withdrawn?.[id]===true && current(cache.at,now,2*day) &&
        cache.at>=Date.parse(retirementSnapshot) && !cache.error && !observed;
    const publicDate=iso(observed)?observed:null;
    const stamp=missing?missing.at:cache?.at;
    const observedAt=Number.isSafeInteger(stamp)&&stamp>0?stamp:null;
    const freshness=withdrawn?'withdrawn':missing?'omitted':!publicDate?(observed==null?'missing':'invalid') :
        !observedAt?'undated':observedAt>now?'future':cache.error?'refresh-failed':
        !current(observedAt,now,2*day)||bundledDate&&observedAt<Date.parse(retirementSnapshot)?'stale':'fresh';
    const fresh=freshness==='fresh';
    const effectiveDate=withdrawn?null:fresh?publicDate:bundledDate;
    const warningDate=effectiveDate&&bundledDate?([effectiveDate,bundledDate].sort()[0]):effectiveDate;
    return {snapshot:retirementSnapshot,bundledDate,publicDate,observedAt,
        ...(base!==model?{baseModel:base}:{}),...(familyRisk(model)?{familyRisk:true}:{}),
        ...(missing?{omitted:true}:{}),...(withdrawn?{withdrawn:true}:{}),
        freshness,conflict:!!(publicDate&&bundledDate&&publicDate!==bundledDate),
        source:withdrawn?'withdrawn':fresh?'public':bundledDate?'bundled':publicDate?'last-known':'unknown',effectiveDate,warningDate};
}

const defaultEndpoint='/v1/audio/translations';
function scopedFor(input,cache,now){
    const route=routeAssessment(input);
    const tier=input.service_tier==null || input.service_tier==='auto'?input.projectTier??input.mode:input.service_tier;
    const endpoint=route.normalizedEndpoint;
    const results=[];
    function add(key,code,bundled){
        const field=cache?.features?.rows?.[key],observed=iso(field)?field:null;
        const missing=cache?.features?.omitted?.[key];
        const last=observed??(iso(missing?.date)?missing.date:null);
        if(!last&&!bundled)return;
        const fresh=!!observed && current(cache.at,now,2*day) && cache.at>=Date.parse(retirementSnapshot) && !cache.error;
        const date=fresh?observed:bundled??last;
        const warningDate=[last,bundled].filter(Boolean).sort()[0];
        results.push({code,date,zone:'Z',scope:key,warningDate,bundledDate:bundled,publicDate:last,
            source:fresh?'public':bundled?'bundled':'last-known',omitted:!!missing,
            conflict:!!(last&&bundled&&last!==bundled),
            timing:!fresh&&!bundled?'unknown':now>=Date.parse(date+'T00:00:00Z')?'date-reached':'scheduled'});
    }
    if(endpoint)add(endpoint,'endpoint',endpoint===defaultEndpoint?'2027-02-26':null);
    const eu=euFastDeadline(retirementBase(input.model));
    if(eu&&(!route.region||route.region==='eu')&&(!tier||['fast','priority','auto'].includes(tier)))
        add('eu-fast',!route.region||!tier||tier==='auto'?'check-eu-fast':'eu-fast',eu);
    return results;
}
export function retirementReport(cache,now=Date.now()){
    const validAt=current(cache?.at,now,2*day)&&cache.at>0;
    const scopes=Object.entries(cache?.features?.rows??{}).filter(([k,v])=>iso(v)&&
        (k==='eu-fast'||k.startsWith('/v1/')&&endpointInfo(k).path===k));
    const uncertain=!!(cache?.features?.unknown?.length||Object.keys(cache?.features?.omitted??{}).length||
        Object.keys(cache?.omitted??{}).length);
    const changedDates=Object.entries(cache?.dates??{}).filter(([id,date])=>valid(id)&&iso(date)&&date!==bundledShutdown(id));
    return {origin:noticesOrigin,digest:cache?.sha256??null,attempt:cache?.checked??null,success:cache?.at??null,
        models:Object.keys(cache?.dates??{}).length,scopeDates:Object.fromEntries(scopes),
        otherDates:changedDates.length,review:uncertain||changedDates.length>0||scopes.some(([k,v])=>v!==({'eu-fast':'2027-01-11',[defaultEndpoint]:'2027-02-26'})[k]),
        freshness:cache?.error?'refresh-failed':!cache?.at?'not-checked':!validAt?'stale':uncertain?'incomplete':'fresh'};
}

function applyScope(issues,item,cache,now){
    for(const scoped of scopedFor(item,cache,now)){
        const at=issues.findIndex(x=>x.code===scoped.code);
        if(at>=0)issues[at]={...issues[at],...scoped};else issues.push(scoped);
    }
    return issues;
}

export async function platformSnapshot(dir){
    try{
        dir??=(await context()).stateDir;
        return (await json(path.join(dir,'cache.json'),{})).platform;}
    catch{return {unreadable:true};}
}

export async function localRecipes(input,dir){
    const report=reviewRecipes(input);
    const now=Date.now(),cache=await platformSnapshot(dir);
    // Historical asOf is an explicit simulation. Current observations must not
    // be silently substituted for an earlier public schedule.
    if(input.asOf!==undefined)return {...report,source:'bundled-as-of-simulation'};
    for(const [i,row] of report.recipes.entries()){
        const recipe=input.recipes[i];
        row.issues=issuesFor(recipe,row.issues,cache,now);
        row.state=row.issues.length?'review':'no-known-match';
    }
    return {...report,calendar:retirementReport(cache,now)};
}

export function planningDates(plan) {
    const {watch,now}=plan[retirementSource]??{now:Date.now()};
    return {...datesFor(plan.model,watch,now),scopes:scopedFor(plan,watch,now),
        unreadable:!!watch?.unreadable,uncertainScope:!!watch?.features?.unknown?.length};
}

export function fundingEvidence(plan,model){
    const {watch,now}=plan[retirementSource]??{now:Date.now()};
    return {[sourceEvidence]:{terms:plan[sourceEvidence]?.terms,
        retirement:datesFor(model,watch,now),unreadable:!!watch?.unreadable}};
}

function issuesFor(recipe,base,cache,now){
    const {model}=recipe;
    const issues=applyScope(base.slice(),recipe,cache,now);
    const evidence=datesFor(model,cache,now);
    const date=evidence.effectiveDate??evidence.publicDate;
    if(evidence.withdrawn){
        const index=issues.findIndex(x=>x.code==='model');
        if(index>=0)issues.splice(index,1);
        issues.push({code:'retirement-withdrawn',source:'public',timing:'withdrawn',retirementEvidence:evidence});
    }
    if(date){
        const at=issues.findIndex(x=>x.code==='model');
        const change={...issues[at],code:'model',date,zone:'Z',source:evidence.source,retirementEvidence:evidence,
            timing:!evidence.effectiveDate?'unknown':now>=Date.parse(date+'T00:00:00Z')?'date-reached':'scheduled'};
        if(at>=0)issues[at]=change;else issues.unshift(change);
    }
    if(evidence.omitted && evidence.bundledDate)issues.push({code:'retirement-record-omitted',
        date:evidence.publicDate,zone:'Z',source:'last-known',timing:'unknown',retirementEvidence:evidence});
    return issues;
}

export async function modelWarnings(dir,cache,now=Date.now()) {
    const watch=await json(path.join(dir,noticeFile),{recipes:[]});
    const fresh=current(cache?.at,now,2*day)&&cache.at>0&&!cache.error&&!Object.keys(cache?.omitted??{}).length;
    if(!Array.isArray(watch.recipes)||watch.recipes.length>512||![undefined,2].includes(watch.version))
        throw Error('Bad watchlist.');
    const checked=watch.recipes.length?reviewRecipes({recipes:watch.recipes,asOf:new Date(now).toISOString()}).recipes:[];
    const rows=watch.recipes.map((recipe,index)=>{
        const {id,model}=recipe;
        if(!valid(retirementBase(model))||!valid(id))throw Error('Bad watchlist.');
        const issues=issuesFor(recipe,checked[index].issues,cache,now);
        const notices=issues.map(issue=>{
            const key=noticeKey(recipe,issue.code,issue.date);
            const legacy=issue.code==='model'?watch.defer?.[model]:null;
            return {...issue,source:issue.source??'bundled',
                deferred:issue.timing==='scheduled'&&(watch.delays?.[key]>now||Boolean(legacy?.date===issue.date&&legacy.until>now))};
        });
        const main=notices.find(x=>!x.deferred)??notices[0];
        return {id,model,notices,incompleteContext:watch.version!==2,
            date:main?.date??null,source:main?.source??'unknown',state:main?.timing??'unknown',deferred:main?.deferred??false};
    });
    const calendar=retirementReport(cache,now);
    return {fresh:fresh&&calendar.freshness==='fresh',rows,calendar};
}

export async function withLifecycle(input,dir,now=Date.now()) {
    const watch=await platformSnapshot(dir);
    const facts=sourceStatus(watch?.sources,now);
    function enrich(plan){
        if(!plan||typeof plan!=='object'||Array.isArray(plan))return plan;
        if(!valid(retirementBase(plan.model)))return {...plan,[sourceEvidence]:facts,[retirementSource]:{watch,now}};
        const evidence=datesFor(plan.model,watch,now);
        // Keep explicit observations (including a reported null) intact.
        // Never promote untrusted JSON to evidence from a local cache refresh.
        return {...plan,[sourceEvidence]:facts,[retirementSource]:{watch,now},
            ...(!Object.hasOwn(plan,'modelObservation')&&evidence.source==='public'?
                {modelObservation:{id:plan.model,shutdown_date:evidence.effectiveDate}}:{})};
    }
    return Array.isArray(input?.requests)&&input.requests.length<=10000?
        {...input,requests:input.requests.map(enrich)}:enrich(input);
}

// Discover read contracts, never call a newly seen endpoint on a name match.
export function discoverFunding({tools=[],schema={},cli='',sdk='',index='',version='unknown',cliVersion=version}) {
    const descriptors=[];
    for(const t of tools)descriptors.push({...t,surface:'mcp',version:t?.version??version});
    const fields=['remaining','organization','currency','asOf'];
    for(const [route,op] of Object.entries(schema?.paths??{})){
        if(!/^\/(?:v1\/)?organization\/api_credit_balance$/.test(route)||!op?.get)continue;
        const payload=readBalanceSchema(schema,op.get.responses?.['200']?.content?.['application/json']?.schema);
        if(payload)descriptors.push({name:'get_organization_api_credit_balance',surface:'plugin',version:schema.version??version,
            annotations:{readOnlyHint:true},outputSchema:payload});
    }
    const candidates=balanceCapabilities(descriptors).candidates.map(c=>c.surface==='plugin'?{...c,surface:'api'}:c);
    const hints=[];
    for(const [surface,text] of Object.entries({cli,sdk,api:index})){
        if(/\b(?:organization[ _./-]+(?:api[ _./-]+)?credit[ _./-]+balance|remaining api credits?|apiCreditBalance)\b/i.test(text))
            hints.push({surface,version:surface==='cli'?cliVersion:version,reason:'check-read-contract'});
    }
    return {candidates,hints,required:fields,automaticInvocation:false};
}

async function localSources(dir,now,safe){
    const host=await safe('connector',async()=>{
        const data=await json(path.join(dir,'funding-tools.json'));
        if(exactZonedTime(data.observedAt)==null||!current(Date.parse(data.observedAt),now)||!valid(data.version)||!Array.isArray(data.tools)||data.tools.length>256)throw Error();
        return data;
    },{tools:[]});
    const schema=await safe('schema',async()=>{
        const input=await json(path.join(dir,'funding-api.json'));
        if(exactZonedTime(input.observedAt)==null||!current(Date.parse(input.observedAt),now)||!valid(input.version))throw Error();
        return input;
    });
    return {host,schema};
}

export async function localCapabilities(dir,now=Date.now()) {
    const {host,schema}=await localSources(dir,now,async(_key,fn,fallback='')=>{
        try{return await fn();}catch{return fallback;}
    });
    return discoverFunding({tools:host.tools,version:host.version,schema}).candidates.map(c=>({...c,
        readOnly:true,scope:'organization',meaning:'remaining-api-credit',fields:['remaining','organization','currency','asOf']}));
}

// Cached public/SDK hints are bounded by their own clock. Local contracts can
// be withdrawn sooner. Re-read those without network, CLI execution or writes.
export async function reconcileFunding(dir,cached,now=Date.now()){
    if(!current(cached?.checked,now))return {funding:null,changed:false};
    const reports={...cached.reports};
    const {host,schema}=await localSources(dir,now,async(key,fn,fallback='')=>{
        try{const value=await fn();reports[key]='checked';return value;}
        catch{reports[key]='unavailable';return fallback;}
    });
    const {candidates}=discoverFunding({tools:host.tools,version:host.version,schema});
    const versions={...cached.versions,connector:host.version,api:schema?.version};
    const changed=!isDeepStrictEqual(candidates,cached.candidates)||
        ['api','connector'].some(key=>versions[key]!==cached.versions?.[key])||
        ['connector','schema'].some(key=>reports[key]!==cached.reports?.[key]);
    return {funding:{...cached,candidates,versions,reports,automaticInvocation:false},changed};
}

export async function scanFunding(dir,cliFile,now=Date.now(),read=publicText) {
    const reports={};
    const safe=async(key,fn,fallback='')=>{
        try { const result=await fn(); reports[key]='checked'; return result; }
        catch{reports[key]='unavailable';return fallback;}
    };
    const types=async p=>(await metadataBytes(fileURLToPath(new URL('./agents-sdk/node_modules/openai/'+p,import.meta.url)))).toString();
    // metadataBytes accepts a filesystem path. Resolve package files locally.
    const {host,schema}=await localSources(dir,now,safe);
    const index=await safe('api',()=>read('reference/llms.txt'));
    const sdk=await safe('sdk',async()=>[await types('client.d.ts'),await types('resources/admin/organization/organization.d.ts')].join('\n'));
    let cliVersion='unknown';
    const cli=await safe('cli',async()=>{
        if(!cliFile)throw Error();
        const {execFile}=await import('node:child_process');
        const {promisify}=await import('node:util');
        const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|SystemRoot|WINDIR|HOME|USERPROFILE|TMP|TEMP|LANG|LOCALAPPDATA)$/i.test(k)));
        env.OPENAI_CLI_NO_UPDATE_CHECK='1';
        env.OPENAI_CLI_NO_AUTO_UPDATE='1';
        const run=async flag=>(await promisify(execFile)(cliFile,[flag],{windowsHide:true,timeout:4000,maxBuffer:500000,env})).stdout;
        cliVersion=(await run('--version')).match(/\b\d+\.\d+\.\d+\b/)?.[0]??'unknown';
        return run('--help');
    });
    const discovery=discoverFunding({tools:host.tools,version:host.version,schema,cli,sdk,index,cliVersion});
    const sdkVersion=await safe('sdkVersion',async()=>JSON.parse(await types('package.json')).version,'unknown');
    return {...discovery,hints:discovery.hints.map(h=>h.surface==='sdk'?{...h,version:sdkVersion}:h),
        versions:{cli:cliVersion,sdk:sdkVersion,connector:host.version,api:schema?.version},reports,checked:now};
}

export async function platformRefresh(dir,old,cliFile,now=Date.now(),read=publicText){
    const funding=await scanFunding(dir,cliFile,now,read).catch(()=>({error:'discovery-unavailable',checked:now,candidates:[]}));
    try{
        const content=await read('docs/deprecations.md');
        const {dates,withdrawn}=readRetirements(content);
        const features=scopedTable(content);
        const prior={...old?.features?.omitted};
        for(const [key,date]of Object.entries(old?.features?.rows??{}))if(iso(date))prior[key]={date,at:old.at};
        for(const key of Object.keys(features.rows))delete prior[key];
        if(Object.keys(prior).length)features.omitted=prior;
        const omitted=Object.create(null);
        for(const [model,entry] of Object.entries(old?.omitted??{}))
            if(valid(model)&&iso(entry?.date))omitted[model]={date:entry.date,at:entry.at};
        for(const [model,date] of Object.entries(old?.dates??{}))
            if(valid(model)&&iso(date))omitted[model]={date,at:old.at};
        for(const key of [...Object.keys(dates),...Object.keys(withdrawn)])delete omitted[key];
        return {dates,at:now,checked:now,funding,sha256:sha(content),features,
            ...(Object.keys(omitted).length?{omitted}:{}),...(Object.keys(withdrawn).length?{withdrawn}:{})};
    }catch{
        return {dates:old?.dates??{},features:old?.features,sha256:old?.sha256,...(old?.omitted?{omitted:old.omitted}:{}),at:old?.at??null,checked:now,error:'retirement-source-unavailable',funding};
    }
}
